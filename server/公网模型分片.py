import hashlib
import json
from pathlib import Path
import sys
import zipfile

src = Path(__file__).resolve().parents[1] / '正式版'
out = Path(sys.argv[1]).resolve()
if out == src or not out.is_dir():
    raise ValueError(out)
model = (src / 'zip-dense.onnx').read_bytes()
digest = '3a6922320f282fb25b024f2989a716b2ddb8925a00dc3a4cb3f268aafd95f089'
if len(model) != 34597753 or hashlib.sha256(model).hexdigest() != digest:
    raise ValueError('模型版本不符')
parts = {'zip-dense.1.bin': model[:17300000], 'zip-dense.2.bin': model[17300000:]}
hashes = {k: hashlib.sha256(v).hexdigest() for k,v in parts.items()}
js = (src / 'vision.js').read_text('utf-8')

def patch(before, after):
    global js
    if js.count(before) != 1:
        raise ValueError(before)
    js = js.replace(before, after)

anchor = '  async function read(name) {'
patch(anchor, '  Object.assign(SIZES, ' + json.dumps({k:len(v) for k,v in parts.items()}) + ');\n'
      + '  const partHashes = ' + json.dumps(hashes) + ';\n' + """
  async function sha256(bytes) {
    const hash = await crypto.subtle.digest('SHA-256', bytes);
    return Array.from(new Uint8Array(hash), x=>x.toString(16).padStart(2,'0')).join('');
  }

""" + anchor)
patch('两个文件分别', '各文件分别')
anchor = '    const task = (async () => {'
patch(anchor, anchor + """
      if (name === 'zip-dense.onnx') {
        const names = Object.keys(partHashes);
        const parts = await Promise.all(names.map(read));
        const bytes = new Uint8Array(parts[0].length + parts[1].length);
        bytes.set(parts[0]);
        bytes.set(parts[1], parts[0].length);
        names.forEach(key=>downloads.delete(key));
        if (bytes.length !== expected || await sha256(bytes) !== '""" + digest + """')
          throw Error('ZIP 模型完整性校验失败');
        return bytes;
      }""")
patch('if (bytes.byteLength===expected) return bytes;',
      'if (bytes.byteLength===expected && (!partHashes[name] || await sha256(bytes)===partHashes[name])) return bytes;')
for name, data in parts.items():
    (out / name).write_bytes(data)
(out / 'vision.js').write_bytes(js.encode())
with zipfile.ZipFile(src / 'source.zip') as original, zipfile.ZipFile(out / 'source.zip','w',zipfile.ZIP_DEFLATED) as dest:
    for name in original.namelist():
        data = original.read(name)
        if name == 'vision.js':
            data = js.encode()
        if name == 'README.txt':
            msg = data.decode().replace('\r','').replace('上述三个文件','head.onnx、ort-wasm-simd-threaded.wasm 和下述两个分片')
            msg += '\n公网版将第 3 项拆为两个文件。请把两个分片原样放在 vision.js 同目录，在 HTTPS 或 localhost 运行。页面按 1、2 顺序自动拼接并验证 SHA256。如需还原单文件，在 Windows 命令提示符中运行下列命令，保留分片供页面读取。\ncopy /b zip-dense.1.bin+zip-dense.2.bin zip-dense.onnx\n'
            data = (msg + ''.join(f'{k} {len(parts[k])} 字节 SHA256 {v}\n' for k,v in hashes.items())).encode()
        dest.writestr(name,data)
