// A stand-in for the Anthropic API for the tests (ANTHROPIC_BASE_URL): it
// keeps the last request it was sent and answers with a canned message that
// echoes the question, so a test can see what reached the model.
import http from 'node:http';

export function startMockAnthropic(port = 8798) {
  let last = null;
  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', c => chunks.push(c));
    req.on('end', () => {
      const body = Buffer.concat(chunks).toString('utf8');
      if (req.method === 'GET' && req.url === '/last') { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify(last)); return; }
      if (req.method === 'POST' && /\/v1\/messages/.test(req.url)) {
        let j = {}; try { j = JSON.parse(body); } catch {}
        last = { headers: req.headers, body: j };
        if (String(j.model || '').includes('fail')) { res.writeHead(500, { 'content-type': 'application/json' }); res.end(JSON.stringify({ type: 'error', error: { type: 'api_error', message: 'mock failure' } })); return; }
        const msgs = j.messages || [];
        const lastUser = msgs.length ? msgs[msgs.length - 1] : { content: '' };
        const blocks = Array.isArray(lastUser.content) ? lastUser.content : [];
        // a streamed request (stream: true) gets the same answer as server-sent events, the way the API streams it;
        // a tool call's input goes as JSON text (o.partial: only that much of it, as when the answer is cut off)
        const reply = (content, stop, o = {}) => {
          if (!j.stream) { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify({ id: 'msg_mock', type: 'message', role: 'assistant', model: j.model, content, stop_reason: stop, stop_sequence: null, usage: { input_tokens: 100, output_tokens: 10 } })); return; }
          res.writeHead(200, { 'content-type': 'text/event-stream' });
          const ev = (type, data) => res.write('event: ' + type + '\ndata: ' + JSON.stringify({ type, ...data }) + '\n\n');
          ev('message_start', { message: { id: 'msg_mock', type: 'message', role: 'assistant', model: j.model, content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 100, output_tokens: 0 } } });
          content.forEach((b, index) => {
            if (b.type === 'tool_use') { const text = o.partial != null ? o.partial : JSON.stringify(b.input); ev('content_block_start', { index, content_block: { type: 'tool_use', id: b.id, name: b.name, input: {} } }); for (let k = 0; k < text.length; k += 40) ev('content_block_delta', { index, delta: { type: 'input_json_delta', partial_json: text.slice(k, k + 40) } }); }
            else { ev('content_block_start', { index, content_block: { type: 'text', text: '' } }); ev('content_block_delta', { index, delta: { type: 'text_delta', text: b.text || '' } }); }
            ev('content_block_stop', { index });
          });
          ev('message_delta', { delta: { stop_reason: stop, stop_sequence: null }, usage: { output_tokens: 10 } });
          ev('message_stop', {});
          res.end();
        };
        // the invoice reader (lib/invoice-read.mjs): a file whose bytes are MOCKINVOICE{json} is "read" as that json; any
        // other file is not an invoice; MOCKINVOICE-FAIL makes the API fail
        if (Array.isArray(j.tools) && j.tools.some(t => t.name === 'record_invoice')) {
          const docs = blocks.filter(b => (b.type === 'document' || b.type === 'image') && b.source && b.source.data).map(b => Buffer.from(b.source.data, 'base64').toString('utf8'));
          const all = docs.join('\n');
          // a request the API turns down as written: MOCKINVOICE-NOFALLBACK refuses one that asks for fallbacks,
          // MOCKINVOICE-NOSTREAM any streamed one, MOCKINVOICE-NEVER every form of it (each a 400, as the API answers)
          const refuse = (msg) => { res.writeHead(400, { 'content-type': 'application/json' }); res.end(JSON.stringify({ type: 'error', error: { type: 'invalid_request_error', message: msg } })); };
          if (/MOCKINVOICE-NEVER/.test(all)) return refuse('mock: this request is not accepted');
          if (/MOCKINVOICE-NOFALLBACK/.test(all) && j.fallbacks) return refuse('mock: fallbacks is not supported with stream');
          if (/MOCKINVOICE-NOSTREAM/.test(all) && j.stream) return refuse('mock: streaming is not supported here');
          if (/MOCKINVOICE-FAIL/.test(all)) { res.writeHead(500, { 'content-type': 'application/json' }); res.end(JSON.stringify({ type: 'error', error: { type: 'api_error', message: 'mock failure' } })); return; }
          // MOCKINVOICE-TEXT: the model answers in words, with no tool call; MOCKINVOICE-CUT<n>{json}: the answer runs
          // out of room n characters into the tool call
          if (/MOCKINVOICE-TEXT/.test(all)) return reply([{ type: 'text', text: 'I am not able to open this file.' }], 'end_turn');
          const cutM = /MOCKINVOICE-CUT(\d+)(\{[\s\S]*\})/.exec(all);
          if (cutM) return reply([{ type: 'tool_use', id: 'toolu_inv', name: 'record_invoice', input: {} }], 'max_tokens', { partial: cutM[2].slice(0, Number(cutM[1])) });
          const m = /MOCKINVOICE(?:-NOFALLBACK|-NOSTREAM)?(\{[\s\S]*\})/.exec(all);
          let input = { readable: false, supplierName: '', invoiceNo: '', invoiceDate: '', vatCharged: false, pricesIncludeVat: false, vatRatePct: 0, lines: [], deliveryCharge: 0, subtotal: 0, vatAmount: 0, total: 0, note: 'This is not an invoice.' };
          if (m) { try { input = { ...input, readable: true, note: '', ...JSON.parse(m[1]) }; } catch {} }
          return reply([{ type: 'tool_use', id: 'toolu_inv', name: 'record_invoice', input }], 'tool_use');
        }
        // after a tool round: a text answer that quotes the results, so a test can see what the tool returned
        const results = blocks.filter(b => b.type === 'tool_result');
        if (results.length) return reply([{ type: 'text', text: 'Mock answer after tools: ' + results.map(r => (r.is_error ? 'ERROR ' : '') + String(r.content).slice(0, 3000)).join(' | ') }], 'end_turn');
        const q = typeof lastUser.content === 'string' ? lastUser.content : blocks.map(b => b.text || '').join(' ');
        // "[tool:NAME {json}]" in the question: the mock calls that tool, the way the model would
        const m = /\[tool:(\w+)\s*(\{[\s\S]*\})?\]/.exec(q);
        if (m && Array.isArray(j.tools) && j.tools.some(t => t.name === m[1])) { let input = {}; try { input = m[2] ? JSON.parse(m[2]) : {}; } catch {} return reply([{ type: 'text', text: 'Let me look.' }, { type: 'tool_use', id: 'toolu_mock_' + Date.now().toString(36), name: m[1], input }], 'tool_use'); }
        return reply([{ type: 'text', text: 'Mock answer to: ' + q.replace(/^\([^)]*\)\s*/, '') }], 'end_turn');
      }
      res.writeHead(404); res.end();
    });
  });
  return new Promise(resolve => server.listen(port, '127.0.0.1', () => resolve({ server, last: () => last, close: () => new Promise(r => server.close(r)) })));
}
if (process.argv[1] && process.argv[1].endsWith('mock-anthropic.mjs')) startMockAnthropic().then(() => console.log('mock anthropic on 8798'));
