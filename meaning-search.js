// Embeds a search query in the browser for meaning search. The model library and weights load
// from a CDN only when meaning search is available and the reader starts using text search,
// so reference lookups and keyword search never wait for them.
const transformersVersion = '4.3.2';
const transformersUrl = 'https://cdn.jsdelivr.net/npm/@huggingface/transformers@' + transformersVersion +
  '/dist/transformers.min.js';

// The server compares int8 values, so the query goes as base64url bytes, scaled so its largest
// component is 127.
function encodeQueryVector(vector) {
  let largest = 0;
  for (const value of vector) largest = Math.max(largest, Math.abs(value));
  if (!largest || !Number.isFinite(largest)) return null;
  const bytes = new Uint8Array(vector.length);
  for (let i = 0; i < vector.length; i++) bytes[i] = Math.round(vector[i] / largest * 127) & 255;
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function readMeaningConfig(value) {
  try {
    const config = JSON.parse(value || 'null');
    return config && typeof config.model === 'string' && Number.isInteger(config.dimensions) ? config : null;
  } catch {
    return null;
  }
}

// `load` imports the library; tests pass a stand-in. One model load is shared by every caller,
// and a failed load can be tried again later.
function createQueryEmbedder(config, load = () => import(transformersUrl)) {
  let model;
  const ready = () => {
    model ??= (async () => {
      const { pipeline } = await load();
      return pipeline('feature-extraction', config.model, { dtype: 'q8' });
    })().catch((error) => {
      model = undefined;
      throw error;
    });
    return model;
  };
  let loaded = false;
  return {
    get loaded() { return loaded; },
    preload() {
      ready().catch(() => {}); // A failed preload is retried when a search needs the model.
    },
    async embed(text) {
      const extract = await ready();
      loaded = true;
      const output = await extract(text, { pooling: 'mean', normalize: true });
      if (output.data.length !== config.dimensions) throw new Error('The meaning model does not match the index.');
      return encodeQueryVector(output.data);
    },
  };
}

export { createQueryEmbedder, encodeQueryVector, readMeaningConfig, transformersUrl, transformersVersion };
