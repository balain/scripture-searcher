const assert = require('node:assert/strict');
const test = require('node:test');
const { createQueryEmbedder, encodeQueryVector, readMeaningConfig } = require('./meaning-search.js');
const { decodeQueryVector } = require('./meaning-index');

test('a browser query vector decodes on the server with the same direction', () => {
  const vector = new Float32Array([0.5, -0.5, 0.5, -0.5]);
  const decoded = decodeQueryVector(encodeQueryVector(vector), 4);
  for (let i = 0; i < 4; i++) assert.ok(Math.abs(decoded[i] - vector[i]) < 0.01);
  assert.equal(encodeQueryVector(new Float32Array(4)), null);
});

test('the meaning setting is read only when it is complete', () => {
  assert.deepEqual(readMeaningConfig('{"model":"m","dimensions":384}'), { model: 'm', dimensions: 384 });
  assert.equal(readMeaningConfig(''), null);
  assert.equal(readMeaningConfig('{"model":"m"}'), null);
  assert.equal(readMeaningConfig('{oops'), null);
});

test('the query model loads once and can be retried after a failure', async () => {
  let loads = 0;
  let fail = true;
  const load = async () => {
    loads++;
    if (fail) throw new Error('offline');
    return {
      pipeline: async (task, model, options) => {
        assert.deepEqual([task, model, options.dtype], ['feature-extraction', 'm', 'q8']);
        return async (text, { pooling, normalize }) => {
          assert.deepEqual([pooling, normalize], ['mean', true]);
          return { data: new Float32Array([text.length, 0, 0]) };
        };
      },
    };
  };
  const embedder = createQueryEmbedder({ model: 'm', dimensions: 3 }, load);
  await assert.rejects(embedder.embed('light'), /offline/);
  fail = false;
  embedder.preload();
  assert.equal(decodeQueryVector(await embedder.embed('light'), 3)[0], 1);
  await embedder.embed('love');
  assert.equal(loads, 2);

  const wrongSize = createQueryEmbedder({ model: 'm', dimensions: 4 }, load);
  await assert.rejects(wrongSize.embed('light'), /does not match/);
});
