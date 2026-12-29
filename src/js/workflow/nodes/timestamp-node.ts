import { ClassicPreset } from 'rete';
import { BaseWorkflowNode } from './base-node';
import { pdfSocket } from '../sockets';
import type { SocketData } from '../types';
import { requirePdfInput, processBatch } from '../types';
import { wfError } from '../errors';
import { timestampPdf } from '../../logic/timestamp-pdf.js';
import { loadPdfDocument } from '../../utils/load-pdf-document.js';

export class TimestampNode extends BaseWorkflowNode {
  readonly category = 'Secure PDF' as const;
  readonly icon = 'ph-clock';
  readonly description =
    'Add a timestamp from FreeTSA (a fingerprint of the PDF is sent, never the PDF)';

  constructor() {
    super('Timestamp');
    this.addInput('pdf', new ClassicPreset.Input(pdfSocket, 'PDF'));
    this.addOutput(
      'pdf',
      new ClassicPreset.Output(pdfSocket, 'Timestamped PDF')
    );
  }

  async data(
    inputs: Record<string, SocketData[]>
  ): Promise<Record<string, SocketData>> {
    const pdfInputs = requirePdfInput(inputs, 'Timestamp');

    return {
      pdf: await processBatch(pdfInputs, async (input) => {
        let bytes: Uint8Array;
        try {
          bytes = await timestampPdf(input.bytes);
        } catch (err) {
          const message = err instanceof Error ? err.message : String(err);
          throw new Error(wfError('timestampFailed', { message }), {
            cause: err,
          });
        }
        const document = await loadPdfDocument(bytes);

        return {
          type: 'pdf',
          document,
          bytes,
          filename: input.filename.replace(/\.pdf$/i, '_timestamped.pdf'),
        };
      }),
    };
  }
}
