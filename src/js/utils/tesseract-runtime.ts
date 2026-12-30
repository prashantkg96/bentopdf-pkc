import Tesseract from 'tesseract.js';
import {
  assertTesseractLanguagesAvailable,
  TESSERACT_AVAILABLE_LANGUAGES_ENV_KEY,
} from './tesseract-language-availability.js';
import { tesseractLanguages } from '../config/tesseract-languages.js';

const TESSERACT_ENV_KEYS = [
  'VITE_TESSERACT_WORKER_URL',
  'VITE_TESSERACT_CORE_URL',
  'VITE_TESSERACT_LANG_URL',
] as const;

const TESSERACT_RUNTIME_ENV_KEYS = [
  ...TESSERACT_ENV_KEYS,
  TESSERACT_AVAILABLE_LANGUAGES_ENV_KEY,
] as const;

type TesseractRuntimeEnvKey = (typeof TESSERACT_RUNTIME_ENV_KEYS)[number];

export type TesseractAssetEnv = Partial<
  Pick<ImportMetaEnv, TesseractRuntimeEnvKey>
>;

export interface TesseractAssetConfig {
  workerPath?: string;
  corePath?: string;
  langPath?: string;
}

export type TesseractLoggerMessage = Tesseract.LoggerMessage;
export type TesseractWorkerOptions = Partial<Tesseract.WorkerOptions>;
export type TesseractWorker = Tesseract.Worker;

// What Chrome, Firefox, Safari and tesseract.js each say when a file could not
// be fetched, by fetch() or by importScripts().
const DOWNLOAD_FAILED =
  /failed to fetch|load failed|network ?error|importscripts/i;

/** PKC: OCR never got going. The message is written to be shown as it is. */
export class OcrStartError extends Error {
  /** True when a file could not be downloaded, false for anything else. */
  readonly download: boolean;

  constructor(language: string, reason: unknown) {
    const detail = reason instanceof Error ? reason.message : String(reason);
    const download = DOWNLOAD_FAILED.test(detail);
    const names = language
      .split('+')
      .map(
        (code) =>
          tesseractLanguages[code as keyof typeof tesseractLanguages] ?? code
      );
    // With several languages, tesseract.js does not say which one failed.
    const files = names.length > 1 ? 'Some of the OCR files' : 'The OCR files';

    super(
      download
        ? `${files} for ${names.join(', ')} could not be downloaded. Connect to the internet and start again. Once downloaded, they also work without a connection.`
        : 'OCR could not start. Reload the page and try again.',
      { cause: reason }
    );
    this.name = 'OcrStartError';
    this.download = download;
  }
}

function getDefaultTesseractAssetEnv(): TesseractAssetEnv {
  return import.meta.env;
}

function normalizeDirectoryUrl(url?: string): string | undefined {
  const trimmed = url?.trim();
  if (!trimmed) return undefined;
  return trimmed.replace(/\/+$/, '');
}

function normalizeFileUrl(url?: string): string | undefined {
  const trimmed = url?.trim();
  if (!trimmed) return undefined;
  return trimmed.replace(/\/+$/, '');
}

export function resolveTesseractAssetConfig(
  env: TesseractAssetEnv = getDefaultTesseractAssetEnv()
): TesseractAssetConfig {
  return {
    workerPath: normalizeFileUrl(env.VITE_TESSERACT_WORKER_URL),
    corePath: normalizeDirectoryUrl(env.VITE_TESSERACT_CORE_URL),
    langPath: normalizeDirectoryUrl(env.VITE_TESSERACT_LANG_URL),
  };
}

export function hasConfiguredTesseractOverrides(
  config: TesseractAssetConfig = resolveTesseractAssetConfig()
): boolean {
  return Boolean(config.workerPath || config.corePath || config.langPath);
}

export function hasCompleteTesseractOverrides(
  config: TesseractAssetConfig = resolveTesseractAssetConfig()
): boolean {
  return Boolean(config.workerPath && config.corePath && config.langPath);
}

export function getIncompleteTesseractOverrideKeys(
  config: TesseractAssetConfig = resolveTesseractAssetConfig()
): Array<(typeof TESSERACT_ENV_KEYS)[number]> {
  if (!hasConfiguredTesseractOverrides(config)) {
    return [];
  }

  return TESSERACT_ENV_KEYS.filter((key) => {
    switch (key) {
      case 'VITE_TESSERACT_WORKER_URL':
        return !config.workerPath;
      case 'VITE_TESSERACT_CORE_URL':
        return !config.corePath;
      case 'VITE_TESSERACT_LANG_URL':
        return !config.langPath;
    }
  });
}

export function buildTesseractWorkerOptions(
  logger?: TesseractWorkerOptions['logger'],
  env: TesseractAssetEnv = getDefaultTesseractAssetEnv()
): TesseractWorkerOptions {
  const config = resolveTesseractAssetConfig(env);

  if (!hasConfiguredTesseractOverrides(config)) {
    return logger ? { logger } : {};
  }

  if (!hasCompleteTesseractOverrides(config)) {
    const missing = getIncompleteTesseractOverrideKeys(config).join(', ');
    throw new Error(
      `Self-hosted OCR assets are partially configured. Set ${missing} together with the other Tesseract asset URLs.`
    );
  }

  return {
    ...(logger ? { logger } : {}),
    workerPath: config.workerPath,
    corePath: config.corePath,
    langPath: config.langPath,
    gzip: true,
  };
}

export async function createConfiguredTesseractWorker(
  language: string,
  oem: Tesseract.OEM,
  logger?: TesseractWorkerOptions['logger'],
  env: TesseractAssetEnv = getDefaultTesseractAssetEnv()
): Promise<TesseractWorker> {
  assertTesseractLanguagesAvailable(language, env);

  // PKC: createWorker() only rejects when its core fails to load. When a
  // language file cannot be downloaded, or the engine refuses it, the promise
  // never settles and the page waits for ever. errorHandler does hear of it.
  // Once OCR has started, a failed job rejects by itself as well, so `failed`
  // has nobody left to tell by then.
  let fail: (reason: unknown) => void = () => {};
  const failed = new Promise<never>((_resolve, reject) => {
    fail = reject;
  });
  const options = {
    ...buildTesseractWorkerOptions(logger, env),
    errorHandler: (reason: unknown) => fail(reason),
  };

  const { result: ready, workers } = collectWorkers(() =>
    Tesseract.createWorker(language, oem, options)
  );

  try {
    return await Promise.race([ready, failed]);
  } catch (reason) {
    workers.forEach((worker) => worker.terminate());
    throw new OcrStartError(language, reason);
  }
}

/**
 * tesseract.js hands its Worker over only once OCR has started, so one that
 * failed to start could never be stopped, and each new try would leave another
 * behind. createWorker() makes it before its first await, so watching the
 * constructor for that one synchronous call is enough.
 */
function collectWorkers<T>(run: () => T): { result: T; workers: Worker[] } {
  const workers: Worker[] = [];
  const NativeWorker = globalThis.Worker;
  if (!NativeWorker) return { result: run(), workers };

  globalThis.Worker = class extends NativeWorker {
    constructor(url: string | URL, options?: WorkerOptions) {
      super(url, options);
      workers.push(this);
    }
  };
  try {
    return { result: run(), workers };
  } finally {
    globalThis.Worker = NativeWorker;
  }
}
