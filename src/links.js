import { spawnSync } from 'node:child_process';

// Keep raw addresses intact for terminal link detection and copying.
export function canvasLinks(text) {
  return text.replace(/^Canvas local: (http:\/\/\S+)$/m, 'Canvas local:\n$1')
    .replace(/^Canvas on your tailnet: (https:\/\/\S+)$/m, '\nCanvas on your tailnet:\n$1');
}

export function qrText(status, encode = spawnSync) {
  const url = status.match(/^Canvas on your tailnet: (https:\/\/\S+)$/m)?.[1];
  if (!url) return status;
  // Pass the capability URL via stdin, never a URL service or process argument.
  const result = encode('qrencode', ['-t', 'UTF8', '-m', '4', '-o', '-'], { input: url, encoding: 'utf8', timeout: 2000 });
  return result.status === 0 && result.stdout ? result.stdout.trimEnd() : 'QR unavailable: install qrencode to generate it locally.';
}
