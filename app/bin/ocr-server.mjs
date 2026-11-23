#!/usr/bin/env node
// The `ocr` container (NEON_ROLE=ocr): see app/memory/ocr-service.mjs. It holds no files or secrets of Neon's, only the token it shares with Neon.
import { createServer } from 'node:http';
import { createOcrService, readToken } from '../memory/ocr-service.mjs';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const token = readToken(process.env.NEON_OCR_TOKEN_FILE || '/run/secrets/ocr/token');
if (token.length < 20) { console.error('ocr: the token is missing or too short'); process.exit(2); }
// the languages that are installed: `tesseract --list-langs`, so a request for one that is not gets a plain answer
let languages = null; try { languages = (await promisify(execFile)('tesseract', ['--list-langs'], { encoding: 'utf8', timeout: 15_000 })).stdout.split('\n').slice(1).map((l) => l.trim()).filter(Boolean); } catch { console.error('ocr: tesseract is not installed in this image'); process.exit(3); }
const service = createOcrService({ token, languages });
const server = createServer((req, res) => { service.handle(req, res); });
server.requestTimeout = 20 * 60_000; server.headersTimeout = 30_000;
server.listen(Number(process.env.NEON_OCR_PORT || 8795), '0.0.0.0', () => console.log(`ocr: ready (languages: ${languages.join(', ')})`));
process.on('SIGTERM', () => server.close(() => process.exit(0)));
