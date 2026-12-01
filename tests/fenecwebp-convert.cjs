process.env.FENECWEBP_ENABLED = "true";
process.env.FENECWEBP_BASE_URL = "https://webp.fenecstudio.com/";
process.env.FENECWEBP_API_KEY = "fwp_test_key";

const test = require("node:test");
const assert = require("node:assert/strict");
const { spawnSync } = require("node:child_process");

const inserts = [];
const pool = require("../dist/db/pool.js");
pool.query = async () => [
  {
    id: "media_test",
    comercio_id: "c1",
    product_id: null,
    is_primary: 0,
    sort_order: 0,
    kind: "image",
    filename: "foto.webp",
    mime: "image/webp",
    size_bytes: 1,
    source_url: null,
    title: "foto.jpg",
    uploaded_at: "2026-12-01",
    product_nombre: null,
    product_sku: null,
  },
];
pool.execute = async (_sql, params) => {
  inserts.push(params);
  return { affectedRows: 1 };
};

const { convertToWebp, fenecwebpConvertConfigured } = require("../dist/services/fenecwebp.client.js");
const { createMedia } = require("../dist/services/media.js");

function jpegDataUrl() {
  return `data:image/jpeg;base64,${Buffer.from("jpeg-bytes").toString("base64")}`;
}

function webpResponse(body = "webp-bytes") {
  return new Response(Buffer.from(body), {
    status: 200,
    headers: { "content-type": "image/webp" },
  });
}

test("POST /convert manda file, format=webp y X-API-Key", async () => {
  assert.equal(fenecwebpConvertConfigured(), true);
  let seen;
  const previous = global.fetch;
  global.fetch = async (url, init) => {
    seen = { url: String(url), init };
    return webpResponse("optimized");
  };
  try {
    const result = await convertToWebp({
      buffer: Buffer.from("jpeg-bytes"),
      filename: "Alfajor.jpg",
      mime: "image/jpeg",
    });
    assert.equal(seen.url, "https://webp.fenecstudio.com/convert");
    assert.equal(seen.init.method, "POST");
    assert.equal(seen.init.headers["X-API-Key"], "fwp_test_key");
    assert.ok(seen.init.signal);
    assert.equal(seen.init.body.get("file").name, "Alfajor.jpg");
    assert.equal(seen.init.body.get("format"), "webp");
    assert.equal(result.filename, "Alfajor.webp");
    assert.equal(result.contentType, "image/webp");
    assert.equal(result.buffer.toString(), "optimized");
  } finally {
    global.fetch = previous;
  }
});

test("createMedia guarda el WebP; un error o un SVG conservan el original", async () => {
  const previous = global.fetch;
  const previousError = console.error;
  const logs = [];
  console.error = (...args) => logs.push(args.map(String).join(" "));
  try {
    inserts.length = 0;
    global.fetch = async () => webpResponse("optimized");
    await createMedia({
      comercioId: "c1",
      filename: "foto.jpg",
      mime: "image/jpeg",
      sizeBytes: 99,
      dataUrl: jpegDataUrl(),
      sourceUrl: "https://cdn.example/foto.jpg",
      title: "Pendiente · SKU1",
    });
    const saved = inserts.at(-1);
    assert.equal(saved[6], "foto.webp");
    assert.equal(saved[7], "image/webp");
    assert.equal(saved[8], Buffer.from("optimized").length);
    assert.equal(
      saved[9],
      `data:image/webp;base64,${Buffer.from("optimized").toString("base64")}`
    );
    assert.equal(saved[10], "https://cdn.example/foto.jpg");
    assert.equal(saved[11], "Pendiente · SKU1");

    global.fetch = async () =>
      new Response(JSON.stringify({ error: { message: "cuota agotada" } }), {
        status: 429,
        headers: { "content-type": "application/json" },
      });
    await createMedia({
      comercioId: "c1",
      filename: "foto.jpg",
      mime: "image/jpeg",
      sizeBytes: 4,
      dataUrl: jpegDataUrl(),
    });
    const failed = inserts.at(-1);
    assert.equal(failed[6], "foto.jpg");
    assert.equal(failed[7], "image/jpeg");
    assert.equal(failed[9], jpegDataUrl());
    assert.match(logs.at(-1), /fenecwebp convert/);
    assert.match(logs.at(-1), /cuota agotada/);
    assert.doesNotMatch(logs.at(-1), /fwp_test_key/);

    let called = false;
    global.fetch = async () => {
      called = true;
      return webpResponse();
    };
    await createMedia({
      comercioId: "c1",
      filename: "logo.svg",
      mime: "image/svg+xml",
      sizeBytes: 8,
      dataUrl: "data:image/svg+xml;base64,PHN2Zy8+",
    });
    assert.equal(called, false);
    assert.equal(inserts.at(-1)[7], "image/svg+xml");

    called = false;
    await createMedia({
      comercioId: "c1",
      filename: "remota.jpg",
      mime: "image/jpeg",
      sizeBytes: 0,
      dataUrl: null,
      sourceUrl: "https://cdn.example/remota.jpg",
    });
    assert.equal(called, false);
    assert.equal(inserts.at(-1)[9], null);
    assert.equal(inserts.at(-1)[10], "https://cdn.example/remota.jpg");
  } finally {
    global.fetch = previous;
    console.error = previousError;
  }
});

test("un timeout de FenecWebP no hace fallar el guardado", async () => {
  const previous = global.fetch;
  const previousError = console.error;
  console.error = () => {};
  inserts.length = 0;
  global.fetch = async (_url, init) => {
    assert.ok(init.signal);
    const err = new Error("The operation was aborted due to timeout");
    err.name = "TimeoutError";
    throw err;
  };
  try {
    await createMedia({
      comercioId: "c1",
      filename: "lenta.jpg",
      mime: "image/jpeg",
      sizeBytes: 4,
      dataUrl: jpegDataUrl(),
    });
    assert.equal(inserts.at(-1)[6], "lenta.jpg");
    assert.equal(inserts.at(-1)[9], jpegDataUrl());
  } finally {
    global.fetch = previous;
    console.error = previousError;
  }
});

test("sin FENECWEBP_ENABLED ni key no está configurado", () => {
  const env = { ...process.env };
  delete env.FENECWEBP_ENABLED;
  delete env.FENECWEBP_API_KEY;
  delete env.FENECWEBP_BASE_URL;
  const result = spawnSync(
    process.execPath,
    [
      "-e",
      `const { fenecwebpConvertConfigured } = require("./dist/services/fenecwebp.client.js");
       if (fenecwebpConvertConfigured()) process.exit(2);
       if (require("./dist/config/env.js").env.fenecwebpBaseUrl !== "https://webp.fenecstudio.com") process.exit(3);`,
    ],
    { env, encoding: "utf8" }
  );
  assert.equal(result.status, 0, result.stderr);
});
