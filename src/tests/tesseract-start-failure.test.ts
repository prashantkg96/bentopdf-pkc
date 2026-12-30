// @vitest-environment node
import { createServer, type Server } from 'node:http';
import { createRequire } from 'node:module';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  createConfiguredTesseractWorker,
  OcrStartError,
} from '../js/utils/tesseract-runtime';

// PKC: the real tesseract.js, not a mock. Its createWorker() never settles when
// a language file cannot be downloaded, so OCR used to wait for ever. An update
// of the library that stops calling errorHandler would bring that back.
describe('OCR without its language file', () => {
  const workerPath = createRequire(import.meta.url).resolve(
    'tesseract.js/src/worker-script/node/index.js'
  );
  let server: Server;
  let url: string;

  beforeAll(async () => {
    server = createServer((_request, response) => {
      response.statusCode = 404;
      response.end();
    });
    await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
    url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  afterAll(() => {
    server.close();
  });

  const start = (langPath: string) =>
    createConfiguredTesseractWorker('zzz_not_cached', 1, () => {}, {
      VITE_TESSERACT_WORKER_URL: workerPath,
      VITE_TESSERACT_CORE_URL: url,
      VITE_TESSERACT_LANG_URL: langPath,
    }).catch((e) => e);

  it('gives up when the file is missing', async () => {
    const error = await start(url);
    expect(error).toBeInstanceOf(OcrStartError);
    expect(error.download).toBe(true);
  }, 30_000);
});
