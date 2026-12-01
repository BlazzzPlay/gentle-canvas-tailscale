import assert from 'node:assert/strict';
import { test } from 'node:test';
import { canvasLinks, qrText } from '../src/links.js';

const local = 'http://127.0.0.1:12345/abcdefghijklmnop/d/site/';
const remote = 'https://example.ts.net:8450/abcdefghijklmnop/d/site/';

test('shows complete addresses on separate lines; never presents an error as a tailnet link', () => {
  assert.equal(canvasLinks(`Canvas local: ${local}\nCanvas on your tailnet: ${remote}`), `Canvas local:\n${local}\n\nCanvas on your tailnet:\n${remote}`);
  assert.equal(canvasLinks(`Canvas local: ${local}\nCould not start the canvas proxy: occupied`), `Canvas local:\n${local}\nCould not start the canvas proxy: occupied`);
});

test('encodes only the active tailnet URL locally over stdin', () => {
  const status = `Canvas local: ${local}\nCanvas on your tailnet: ${remote}`;
  assert.equal(qrText(status, (program, args, options) => {
    assert.equal(program, 'qrencode');
    assert.ok(!args.includes(remote));
    assert.equal(options.input, remote);
    return { status: 0, stdout: '██\n' };
  }), '██');
  assert.equal(qrText('Not connected', () => assert.fail()), 'Not connected');
  assert.match(qrText(status, () => ({status: null})), /install qrencode/);
});
