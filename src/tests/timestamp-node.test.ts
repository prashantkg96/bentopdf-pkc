import { describe, it, expect, vi, beforeEach } from 'vitest';

// Mock external dependencies before importing the node
vi.mock('rete', () => ({
  ClassicPreset: {
    Node: class {
      addInput() {}
      addOutput() {}
      addControl() {}
      controls: Record<string, unknown> = {};
    },
    Input: class {
      constructor(
        public socket: unknown,
        public label: string
      ) {}
    },
    Output: class {
      constructor(
        public socket: unknown,
        public label: string
      ) {}
    },
    InputControl: class {
      value: string;
      constructor(
        public type: string,
        public options: { initial: string }
      ) {
        this.value = options.initial;
      }
    },
  },
}));

vi.mock('@/js/workflow/sockets', () => ({
  pdfSocket: {},
}));

vi.mock('@/js/workflow/nodes/base-node', () => ({
  BaseWorkflowNode: class {
    addInput() {}
    addOutput() {}
    addControl() {}
    controls: Record<string, unknown> = {};
    sanitizeControlValue(key: string, value: unknown): unknown {
      const control = this.controls[key];
      if (!control || typeof control !== 'object' || !('value' in control)) {
        return value;
      }
      const current = (control as { value: unknown }).value;
      if (current === null || current === undefined) {
        return value;
      }
      if (typeof value !== typeof current) {
        return current;
      }
      return value;
    }
  },
}));

vi.mock('@/js/utils/load-pdf-document', () => ({
  loadPdfDocument: vi.fn().mockResolvedValue({}),
}));

vi.mock('@/js/logic/timestamp-pdf', () => ({
  timestampPdf: vi.fn().mockResolvedValue(new Uint8Array([1, 2, 3])),
}));

vi.mock('@/js/workflow/types', () => ({
  requirePdfInput: vi.fn((inputs: Record<string, unknown[]>) => inputs['pdf']),
  processBatch: vi.fn(
    async (
      inputs: Array<{ bytes: Uint8Array; filename: string }>,
      fn: (input: { bytes: Uint8Array; filename: string }) => Promise<unknown>
    ) => {
      const results = [];
      for (const input of inputs) {
        results.push(await fn(input));
      }
      return results;
    }
  ),
}));

import { TimestampNode } from '@/js/workflow/nodes/timestamp-node';
import { timestampPdf } from '@/js/logic/timestamp-pdf';

describe('TimestampNode', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('should be instantiable', () => {
    const node = new TimestampNode();
    expect(node).toBeDefined();
  });

  it('should have the correct category', () => {
    const node = new TimestampNode();
    expect(node.category).toBe('Secure PDF');
  });

  it('should have the correct icon', () => {
    const node = new TimestampNode();
    expect(node.icon).toBe('ph-clock');
  });

  it('says who gets what in its description', () => {
    expect(new TimestampNode().description).toMatch(/FreeTSA.*fingerprint/);
  });

  it('has no service to choose, so an old saved choice is dropped', () => {
    expect(new TimestampNode().controls).toEqual({});
  });

  it('should timestamp the input bytes via data()', async () => {
    const node = new TimestampNode();
    const mockInput = [
      {
        type: 'pdf' as const,
        document: {} as never,
        bytes: new Uint8Array([1, 2, 3]),
        filename: 'test.pdf',
      },
    ];

    await node.data({ pdf: mockInput });

    expect(timestampPdf).toHaveBeenCalledWith(mockInput[0].bytes);
  });

  it('should generate _timestamped suffix in output filename via data()', async () => {
    const node = new TimestampNode();
    const mockInput = [
      {
        type: 'pdf' as const,
        document: {} as never,
        bytes: new Uint8Array([1, 2, 3]),
        filename: 'report.pdf',
      },
    ];

    const result = (await node.data({ pdf: mockInput })) as unknown as {
      pdf: Array<{ filename: string }>;
    };

    expect(result.pdf[0].filename).toBe('report_timestamped.pdf');
  });

  it('should wrap errors from timestampPdf with the original cause', async () => {
    const originalError = new Error('Network error');
    vi.mocked(timestampPdf).mockRejectedValueOnce(originalError);
    const node = new TimestampNode();

    let caught: Error | null = null;
    try {
      await node.data({
        pdf: [
          {
            type: 'pdf' as const,
            document: {} as never,
            bytes: new Uint8Array([1]),
            filename: 'test.pdf',
          },
        ],
      });
    } catch (err) {
      caught = err as Error;
    }

    expect(caught).toBeInstanceOf(Error);
    expect(caught?.cause).toBe(originalError);
  });
});
