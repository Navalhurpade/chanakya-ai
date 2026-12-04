import { BrowserWindow, dialog, ipcMain } from 'electron';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { OfficeParser } from 'officeparser';
import {
  attachmentChannels,
  MAX_ATTACHMENT_TEXT_CHARACTERS,
  MAX_ATTACHMENTS_PER_MESSAGE,
  pickAttachmentsResultSchema,
} from '../shared/attachment-contracts';
import { assertTrustedSender } from './provider-ipc';

const MAX_ATTACHMENT_FILE_BYTES = 20 * 1024 * 1024;
const FILE_FILTER_EXTENSIONS = [
  'docx',
  'docm',
  'dotx',
  'dotm',
  'xlsx',
  'xlsm',
  'xltx',
  'xltm',
  'pptx',
  'pptm',
  'potx',
  'potm',
  'ppsx',
  'ppsm',
  'odt',
  'odp',
  'ods',
  'odg',
  'pdf',
  'rtf',
  'csv',
  'md',
  'txt',
  'html',
  'htm',
  'epub',
  'tex',
];

export function registerAttachmentIpc(
  isTrustedSender: (senderId: number) => boolean,
) {
  ipcMain.handle(attachmentChannels.pickFiles, async (event) => {
    assertTrustedSender(event, isTrustedSender);
    const parent = BrowserWindow.fromWebContents(event.sender);
    if (!parent)
      throw new Error('The attachment picker requires an app window.');

    const selection = await dialog.showOpenDialog(parent, {
      title: 'Attach documents',
      properties: ['openFile', 'multiSelections'],
      filters: [
        {
          name: 'Documents',
          extensions: FILE_FILTER_EXTENSIONS,
        },
      ],
    });
    if (selection.canceled) return [];
    if (selection.filePaths.length > MAX_ATTACHMENTS_PER_MESSAGE) {
      throw new Error(
        `You can attach up to ${MAX_ATTACHMENTS_PER_MESSAGE} files to a message.`,
      );
    }

    const files = [];
    for (const filePath of selection.filePaths) {
      const stat = await fs.stat(filePath);
      if (!stat.isFile()) {
        throw new Error(`"${path.basename(filePath)}" is not a regular file.`);
      }
      if (stat.size > MAX_ATTACHMENT_FILE_BYTES) {
        throw new Error(
          `"${path.basename(filePath)}" exceeds the 20 MB limit.`,
        );
      }

      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 45_000);
      try {
        const ast = await OfficeParser.parseOffice(filePath, {
          abortSignal: controller.signal,
          ...(path.extname(filePath).toLowerCase() === '.txt'
            ? { fileType: 'md' as const }
            : {}),
        });
        const { value } = await ast.to('text');
        const extractedText = value.trim();
        if (!extractedText) {
          throw new Error(
            `No readable text was found in "${path.basename(filePath)}".`,
          );
        }
        files.push({
          name: path.basename(filePath),
          content: extractedText.slice(0, MAX_ATTACHMENT_TEXT_CHARACTERS),
          truncated: extractedText.length > MAX_ATTACHMENT_TEXT_CHARACTERS,
        });
      } finally {
        clearTimeout(timeout);
      }
    }

    return pickAttachmentsResultSchema.parse(files);
  });
}
