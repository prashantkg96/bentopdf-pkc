import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { createWorker } = vi.hoisted(() => ({
  createWorker: vi.fn(),
}));

vi.mock('tesseract.js', () => ({
  default: {
    createWorker,
  },
}));

import {
  buildTesseractWorkerOptions,
  createConfiguredTesseractWorker,
  getIncompleteTesseractOverrideKeys,
  hasCompleteTesseractOverrides,
  hasConfiguredTesseractOverrides,
  OcrStartError,
  resolveTesseractAssetConfig,
} from '../js/utils/tesseract-runtime';
import {
  assertTesseractLanguagesAvailable,
  getAvailableTesseractLanguageEntries,
  getUnavailableTesseractLanguages,
  UnsupportedOcrLanguageError,
} from '../js/utils/tesseract-language-availability';

describe('tesseract-runtime', () => {
  beforeEach(() => {
    createWorker.mockReset();
  });

  it('normalizes self-hosted OCR asset URLs', () => {
    const config = resolveTesseractAssetConfig({
      VITE_TESSERACT_WORKER_URL:
        'https://internal.example.com/ocr/worker.min.js/',
      VITE_TESSERACT_CORE_URL: 'https://internal.example.com/ocr/core/',
      VITE_TESSERACT_LANG_URL: 'https://internal.example.com/ocr/lang-data/',
    });

    expect(config).toEqual({
      workerPath: 'https://internal.example.com/ocr/worker.min.js',
      corePath: 'https://internal.example.com/ocr/core',
      langPath: 'https://internal.example.com/ocr/lang-data',
    });
    expect(hasConfiguredTesseractOverrides(config)).toBe(true);
    expect(hasCompleteTesseractOverrides(config)).toBe(true);
  });

  it('returns logger-only options when no self-hosted OCR assets are configured', () => {
    const logger = vi.fn();

    expect(buildTesseractWorkerOptions(logger, {})).toEqual({ logger });
    expect(
      hasConfiguredTesseractOverrides(resolveTesseractAssetConfig({}))
    ).toBe(false);
  });

  it('throws on partial OCR asset configuration', () => {
    const env = {
      VITE_TESSERACT_WORKER_URL:
        'https://internal.example.com/ocr/worker.min.js',
      VITE_TESSERACT_CORE_URL: 'https://internal.example.com/ocr/core',
    };

    expect(
      getIncompleteTesseractOverrideKeys(resolveTesseractAssetConfig(env))
    ).toEqual(['VITE_TESSERACT_LANG_URL']);
    expect(() => buildTesseractWorkerOptions(undefined, env)).toThrow(
      'Self-hosted OCR assets are partially configured'
    );
  });

  it('passes configured OCR asset URLs to Tesseract.createWorker', async () => {
    const logger = vi.fn();
    createWorker.mockResolvedValue({ id: 'worker' });

    await createConfiguredTesseractWorker('eng', 1, logger, {
      VITE_TESSERACT_WORKER_URL:
        'https://internal.example.com/ocr/worker.min.js',
      VITE_TESSERACT_CORE_URL: 'https://internal.example.com/ocr/core',
      VITE_TESSERACT_LANG_URL: 'https://internal.example.com/ocr/lang-data',
    });

    expect(createWorker).toHaveBeenCalledWith('eng', 1, {
      logger,
      workerPath: 'https://internal.example.com/ocr/worker.min.js',
      corePath: 'https://internal.example.com/ocr/core',
      langPath: 'https://internal.example.com/ocr/lang-data',
      gzip: true,
      errorHandler: expect.any(Function),
    });
  });

  it('filters OCR language entries when the build restricts bundled languages', () => {
    expect(
      getAvailableTesseractLanguageEntries({
        VITE_TESSERACT_AVAILABLE_LANGUAGES: 'eng,deu',
      })
    ).toEqual([
      ['eng', 'English'],
      ['deu', 'German'],
    ]);
  });

  it('reports unavailable OCR languages for restricted air-gap builds', () => {
    expect(
      getUnavailableTesseractLanguages('eng+fra', {
        VITE_TESSERACT_AVAILABLE_LANGUAGES: 'eng,deu',
      })
    ).toEqual(['fra']);

    expect(() =>
      assertTesseractLanguagesAvailable('eng+fra', {
        VITE_TESSERACT_AVAILABLE_LANGUAGES: 'eng,deu',
      })
    ).toThrow(UnsupportedOcrLanguageError);
  });

  it('blocks worker creation when OCR requests an unbundled language', async () => {
    await expect(
      createConfiguredTesseractWorker('fra', 1, undefined, {
        VITE_TESSERACT_AVAILABLE_LANGUAGES: 'eng,deu',
      })
    ).rejects.toThrow('This PKC PDF Tools build only bundles OCR data for');

    expect(createWorker).not.toHaveBeenCalled();
  });

  describe('when OCR cannot start', () => {
    const terminate = vi.fn();
    class FakeWorker {
      terminate = terminate;
    }

    // As tesseract.js 7 does it: it makes its Worker, tells errorHandler about
    // a failed language file, and leaves its own promise open for ever.
    function failWith(reason: string) {
      createWorker.mockImplementation((_language, _oem, options) => {
        new Worker('worker.min.js');
        setTimeout(() => options.errorHandler(reason), 0);
        return new Promise(() => {});
      });
    }

    beforeEach(() => {
      terminate.mockReset();
      vi.stubGlobal('Worker', FakeWorker);
    });

    afterEach(() => {
      vi.unstubAllGlobals();
    });

    it.each([
      ['Chrome', 'TypeError: Failed to fetch'],
      ['Firefox', 'TypeError: NetworkError when attempting to fetch resource.'],
      ['Safari', 'TypeError: Load failed'],
      [
        'a bad answer',
        'Error: Network error while fetching https://x.example/hin.traineddata.gz. Response code: 404',
      ],
      [
        'the core',
        "NetworkError: Failed to execute 'importScripts' on 'WorkerGlobalScope': The script failed to load.",
      ],
    ])('says so when a download fails (%s)', async (_who, reason) => {
      failWith(reason);

      const error = await createConfiguredTesseractWorker(
        'eng+hin',
        1,
        undefined,
        {}
      ).catch((e) => e);

      expect(error).toBeInstanceOf(OcrStartError);
      expect(error.download).toBe(true);
      expect(error.message).toContain('OCR files for English, Hindi could not');
      expect(error.message).toContain('Connect to the internet');
      expect(error.cause).toBe(reason);
    });

    it.each([
      ['hin', 'The OCR files for Hindi could not be downloaded.'],
      [
        'eng+hin',
        'Some of the OCR files for English, Hindi could not be downloaded.',
      ],
    ])('names the languages (%s)', (language, words) => {
      expect(
        new OcrStartError(language, 'TypeError: Failed to fetch').message
      ).toContain(words);
    });

    it('does not blame the connection for any other failure', async () => {
      failWith('initialization failed');

      const error = await createConfiguredTesseractWorker(
        'hin',
        1,
        undefined,
        {}
      ).catch((e) => e);

      expect(error).toBeInstanceOf(OcrStartError);
      expect(error.download).toBe(false);
      expect(error.message).toBe(
        'OCR could not start. Reload the page and try again.'
      );
    });

    it('stops the worker that failed, and leaves Worker as it was', async () => {
      failWith('TypeError: Failed to fetch');

      const started = createConfiguredTesseractWorker('hin', 1, undefined, {});
      expect(globalThis.Worker).toBe(FakeWorker);
      await started.catch(() => {});

      expect(terminate).toHaveBeenCalledTimes(1);
    });

    it('leaves a worker that started alone when a later job fails', async () => {
      const started = { id: 'worker' };
      createWorker.mockImplementation(async () => {
        new Worker('worker.min.js');
        return started;
      });

      await expect(
        createConfiguredTesseractWorker('hin', 1, undefined, {})
      ).resolves.toBe(started);
      createWorker.mock.calls[0][2].errorHandler('recognize failed');
      await new Promise((resolve) => setTimeout(resolve, 0));

      expect(terminate).not.toHaveBeenCalled();
    });
  });
});
