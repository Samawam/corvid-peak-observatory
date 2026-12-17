// Dependency injection is only for local tests. index.ts retains Deno.serve.
// This module never consumes owner IDs, object paths or storage tokens from clients.
// The catalogue is a single keeper-owned JSON object in Storage; the restricted
// migration subset could not express this site's schema, so Storage is the
// durable store and story.version provides compare-and-set edits.
export function application({ storage, requireUser, BackendError }) {
  const uuid = v => typeof v === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(v);
  const fail = (code, status) => { throw new BackendError(code, status); };
  const CATALOG_PATH = 'tales/catalog.json';
  const IMAGE_TYPES = ['image/png', 'image/jpeg', 'image/webp'];
  const MAX_PLATE_BYTES = 8 * 1024 * 1024;

  async function input(request) {
    if (!request.headers.get('content-type')?.startsWith('application/json')) fail('invalid_input', 400);
    const reader = request.body?.getReader(); if (!reader) fail('invalid_input', 400);
    let size = 0; const chunks = [];
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        size += value.length;
        if (size > 8192) { await reader.cancel(); fail('payload_too_large', 413); }
        chunks.push(value);
      }
    } finally { reader.releaseLock(); }
    const bytes = new Uint8Array(size); let offset = 0;
    for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.length; }
    try { return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)); }
    catch { fail('invalid_input', 400); }
  }

  async function readCatalog() {
    try {
      const res = await storage.download(CATALOG_PATH);
      if (!res.ok) return { version: 1, stories: [] };
      const parsed = JSON.parse(await res.text());
      if (!parsed || !Array.isArray(parsed.stories)) return { version: 1, stories: [] };
      return parsed;
    } catch (error) {
      if (error?.code === 'storage_object_not_found') return { version: 1, stories: [] };
      fail('storage_unavailable', 503);
    }
  }

  async function writeCatalog(catalog) {
    try {
      await storage.upload(CATALOG_PATH, new TextEncoder().encode(JSON.stringify(catalog)), {
        contentType: 'application/json; charset=utf-8', upsert: true
      });
    } catch { fail('storage_unavailable', 503); }
  }

  function findStory(catalog, id) { return catalog.stories.find(s => s.id === id); }

  async function signedPlates(plates) {
    const signed = [];
    for (const plate of plates) {
      let url = null;
      if (plate.status === 'ready') {
        try { url = (await storage.createSignedUrl(plate.object_path, 3600)).signedUrl; }
        catch { url = null; }
      }
      signed.push(Object.assign({}, plate, { url }));
    }
    return signed;
  }

  // Content-Length may be absent or misleading. Bound the bytes actually read.
  async function verifyUpload(response) {
    const type = response.headers.get('content-type')?.split(';')[0].trim().toLowerCase();
    if (!response.ok || !response.body || !IMAGE_TYPES.includes(type)) {
      await response.body?.cancel(); fail('invalid_upload', 422);
    }
    const reader = response.body.getReader(); let size = 0, timedOut = false;
    const timer = setTimeout(() => { timedOut = true; void reader.cancel().catch(() => {}); }, 15000);
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (timedOut) fail('storage_unavailable', 503);
        if (done) break;
        size += value.byteLength;
        if (size > MAX_PLATE_BYTES) fail('invalid_upload', 422);
      }
      if (size === 0) fail('invalid_upload', 422);
      return { size, contentType: type };
    } catch (error) {
      if (error instanceof BackendError) throw error;
      fail('storage_unavailable', 503);
    } finally { clearTimeout(timer); await reader.cancel().catch(() => {}); reader.releaseLock(); }
  }

  return async ctx => {
    const request = ctx.request;
    // Gateway preserves the suffix but replaces app with the deployment's
    // physical Function name. Provider may strip /functions/v1 before invocation.
    const pathname = new URL(request.url).pathname;
    const match = pathname.match(/^\/(?:functions\/v1\/)?(?:app|app-d[0-9a-f]{32})(\/.*)?$/);
    if (!match) fail('not_found', 404);
    const path = match[1] || '/';

    if (path === '/api/health' && request.method === 'GET') return Response.json({ ok: true });

    if (path === '/api/stories' && request.method === 'GET') {
      const catalog = await readCatalog();
      const out = [];
      for (const story of catalog.stories.filter(s => s.status === 'published')) {
        const ready = story.plates.filter(p => p.status === 'ready').sort((a, b) => a.position - b.position);
        const cover = ready.length ? (await signedPlates([ready[0]]))[0].url : null;
        out.push({ id: story.id, title: story.title, synopsis: story.synopsis, status: story.status, plate_count: ready.length, cover, created_at: story.created_at });
      }
      out.sort((a, b) => String(a.created_at).localeCompare(String(b.created_at)));
      return Response.json(out, { headers: { 'cache-control': 'no-store' } });
    }

    const publicStory = path.match(/^\/api\/stories\/([0-9a-f-]{36})$/);
    if (publicStory && uuid(publicStory[1]) && request.method === 'GET') {
      const catalog = await readCatalog();
      const story = findStory(catalog, publicStory[1]);
      if (!story || story.status !== 'published') fail('not_found', 404);
      const ready = story.plates.filter(p => p.status === 'ready').sort((a, b) => a.position - b.position);
      return Response.json({
        id: story.id, title: story.title, synopsis: story.synopsis, status: story.status,
        plates: await signedPlates(ready)
      }, { headers: { 'cache-control': 'no-store' } });
    }

    const user = requireUser(ctx);
    if (path === '/api/me' && request.method === 'GET') return Response.json({ id: user.id, name: user.name });

    if (path === '/api/studio/stories' && request.method === 'GET') {
      const catalog = await readCatalog();
      const out = [];
      for (const story of catalog.stories.filter(s => s.owner_id === user.id)) {
        out.push(Object.assign({}, story, { plates: await signedPlates(story.plates.slice().sort((a, b) => a.position - b.position)) }));
      }
      out.sort((a, b) => String(a.created_at).localeCompare(String(b.created_at)));
      return Response.json(out, { headers: { 'cache-control': 'no-store' } });
    }

    if (path === '/api/studio/stories' && request.method === 'POST') {
      const body = await input(request);
      const key = request.headers.get('idempotency-key');
      if (!uuid(key)) fail('invalid_input', 400);
      if (typeof body?.title !== 'string' || !body.title.trim() || body.title.length > 120) fail('invalid_input', 400);
      if (typeof body?.synopsis !== 'string' || !body.synopsis.trim() || body.synopsis.length > 600) fail('invalid_input', 400);
      const catalog = await readCatalog();
      const prior = catalog.stories.find(s => s.owner_id === user.id && s.idempotency_key === key);
      if (prior) {
        if (prior.title !== body.title.trim() || prior.synopsis !== body.synopsis.trim()) fail('idempotency_conflict', 409);
        return Response.json({ id: prior.id, title: prior.title, synopsis: prior.synopsis, status: prior.status, version: prior.version });
      }
      const now = new Date().toISOString();
      const story = {
        id: crypto.randomUUID(), owner_id: user.id, idempotency_key: key,
        title: body.title.trim(), synopsis: body.synopsis.trim(),
        status: 'draft', version: 1, created_at: now, updated_at: now, plates: []
      };
      catalog.stories.push(story);
      await writeCatalog(catalog);
      return Response.json({ id: story.id, title: story.title, synopsis: story.synopsis, status: story.status, version: story.version }, { status: 201 });
    }

    const storyRoute = path.match(/^\/api\/studio\/stories\/([0-9a-f-]{36})$/);
    if (storyRoute && uuid(storyRoute[1]) && (request.method === 'PATCH' || request.method === 'DELETE')) {
      const catalog = await readCatalog();
      const story = findStory(catalog, storyRoute[1]);
      if (!story || story.owner_id !== user.id) fail('not_found', 404);
      if (request.method === 'DELETE') {
        const paths = story.plates.map(p => p.object_path);
        if (paths.length) { try { await storage.remove(paths); } catch { fail('storage_unavailable', 503); } }
        catalog.stories = catalog.stories.filter(s => s.id !== story.id);
        await writeCatalog(catalog);
        return Response.json({ id: story.id, deleted: true });
      }
      const body = await input(request);
      if (!Number.isInteger(body?.version) || body.version < 1 || body.version !== story.version) fail('write_conflict', 409);
      if (body.title !== undefined) {
        if (typeof body.title !== 'string' || !body.title.trim() || body.title.length > 120) fail('invalid_input', 400);
        story.title = body.title.trim();
      }
      if (body.synopsis !== undefined) {
        if (typeof body.synopsis !== 'string' || !body.synopsis.trim() || body.synopsis.length > 600) fail('invalid_input', 400);
        story.synopsis = body.synopsis.trim();
      }
      if (body.status !== undefined) {
        if (body.status !== 'draft' && body.status !== 'published') fail('invalid_input', 400);
        story.status = body.status;
      }
      story.version += 1;
      story.updated_at = new Date().toISOString();
      await writeCatalog(catalog);
      return Response.json({ id: story.id, title: story.title, synopsis: story.synopsis, status: story.status, version: story.version });
    }

    const plateCreate = path.match(/^\/api\/studio\/stories\/([0-9a-f-]{36})\/plates$/);
    if (plateCreate && uuid(plateCreate[1]) && request.method === 'POST') {
      const body = await input(request);
      if (typeof body?.caption !== 'string' || body.caption.length > 400) fail('invalid_input', 400);
      if (!Number.isInteger(body?.position) || body.position < 1 || body.position > 100) fail('invalid_input', 400);
      if (!Number.isInteger(body?.size) || body.size <= 0 || body.size > MAX_PLATE_BYTES) fail('invalid_upload', 422);
      if (!IMAGE_TYPES.includes(body?.contentType)) fail('invalid_upload', 422);
      const catalog = await readCatalog();
      const story = findStory(catalog, plateCreate[1]);
      if (!story || story.owner_id !== user.id) fail('not_found', 404);
      const id = crypto.randomUUID();
      const objectPath = 'plates/' + id;
      story.plates.push({
        id, story_id: story.id, owner_id: user.id, object_path: objectPath,
        caption: body.caption.trim(), position: body.position, status: 'pending',
        content_type: body.contentType, size_bytes: body.size, created_at: new Date().toISOString()
      });
      await writeCatalog(catalog);
      const signed = await storage.createSignedUploadUrl(objectPath, { upsert: false });
      return Response.json({ id, signedUrl: signed.signedUrl }, { status: 201, headers: { 'cache-control': 'no-store' } });
    }

    const plateRoute = path.match(/^\/api\/studio\/plates\/([0-9a-f-]{36})$/);
    if (plateRoute && uuid(plateRoute[1]) && request.method === 'DELETE') {
      const catalog = await readCatalog();
      let target = null;
      for (const story of catalog.stories) {
        const plate = story.plates.find(p => p.id === plateRoute[1]);
        if (plate && story.owner_id === user.id) { target = { story, plate }; break; }
      }
      if (!target) fail('not_found', 404);
      try { await storage.remove([target.plate.object_path]); }
      catch { fail('storage_unavailable', 503); }
      target.story.plates = target.story.plates.filter(p => p.id !== target.plate.id);
      await writeCatalog(catalog);
      return Response.json({ id: target.plate.id, deleted: true });
    }

    const plateAction = path.match(/^\/api\/studio\/plates\/([0-9a-f-]{36})\/complete$/);
    if (plateAction && uuid(plateAction[1]) && request.method === 'POST') {
      const catalog = await readCatalog();
      let target = null;
      for (const story of catalog.stories) {
        const plate = story.plates.find(p => p.id === plateAction[1]);
        if (plate && story.owner_id === user.id) { target = { story, plate }; break; }
      }
      if (!target) fail('not_found', 404);
      if (target.plate.status === 'ready') return Response.json({ id: target.plate.id, status: 'ready' });
      // Do not trust the browser's completion claim. Verify the actual object.
      let uploaded;
      try { uploaded = await storage.download(target.plate.object_path); }
      catch (error) { if (error?.code === 'storage_object_not_found') fail('upload_pending', 409); throw error; }
      const actual = await verifyUpload(uploaded);
      target.plate.status = 'ready';
      target.plate.size_bytes = actual.size;
      target.plate.content_type = actual.contentType;
      await writeCatalog(catalog);
      return Response.json({ id: target.plate.id, status: 'ready' });
    }

    fail('not_found', 404);
  };
}
