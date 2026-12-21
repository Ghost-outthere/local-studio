// Turns the end of a failed job's output into one plain sentence and a thing to try.
const RULES = [
  [/out of memory|OutOfMemoryError|CUDA error: out of memory|CUBLAS_STATUS_ALLOC_FAILED|failed to allocate .*(?:GiB|MiB)|Allocation on device/i, 'gpu_memory',
    () => 'The graphics card ran out of memory.', 'Close other programs that use the card, lower the picture size or batch size, then retry.'],
  [/No space left on device|not enough space on the disk|ENOSPC|disk is full|OSError: \[Errno 28\]/i, 'disk',
    () => 'The disk filled up.', 'Free some space (a cleanup rule can do it), then retry. The job can carry on if the script checks LS_JOB_RESUME.'],
  [/ModuleNotFoundError: No module named ['"]([\w.\-]+)['"]/i, 'module',
    (m) => `A Python package is missing: ${m[1]}.`, (m) => `Install it with “pip install ${m[1].split('.')[0]}” in the Python this job uses, then retry.`],
  [/ImportError: (?:cannot import name|DLL load failed)[^\r\n]*/i, 'import',
    (m) => 'A Python package failed to load: ' + m[0].slice(0, 120) + '.', 'It is usually a version mismatch. Reinstall or update that package, then retry.'],
  [/(?:checkpoint|model|lora|vae|safetensors|ckpt)[^\r\n]{0,60}(?:not found|missing|does not exist)|Value not in list: [a-z_]*name[^\r\n]*|Cannot find .*\.(?:safetensors|ckpt|gguf|pt)\b/i, 'model',
    (m) => 'A model file the job needs was not found.' + (m[0].length < 140 ? ' (' + m[0].trim() + ')' : ''), 'Check the model name in the script and that the file is in the ComfyUI models folder.'],
  [/(?:FileNotFoundError|No such file or directory|cannot find path|Could not find (?:a part of the path|file))[^\r\n]*?['"]?([A-Za-z]:\\[^'"\r\n]+|\S+\.\w{2,5})['"]?/i, 'missing_file',
    (m) => `A file or folder was not found${m[1] ? ': ' + m[1].slice(0, 120) : ''}.`, 'Check the path in the script and the working folder, then retry.'],
  [/PermissionError|Access is denied|UnauthorizedAccessException|Permission denied/i, 'permission',
    () => 'Windows refused access to a file or folder.', 'Close whatever has the file open, or pick a folder you can write to, then retry.'],
  [/ConnectionRefusedError|Connection refused|actively refused|Max retries exceeded[^\r\n]*(?:8188|127\.0\.0\.1)|Failed to establish a new connection/i, 'connection',
    () => 'The job could not reach ComfyUI (or another local service).', 'Make sure ComfyUI is running and that “Start ComfyUI for it” is on for this job, then retry.'],
];
function explain(output, note = '') {
  const text = String(output || '') + '\n' + String(note || '');
  if (/Pre-flight check failed/i.test(text)) return { kind: 'preflight', reason: 'The pre-flight check stopped it before it started.', fix: String(note).replace(/^.*?Pre-flight check failed:\s*/i, '').slice(0, 200) || 'Fix what the check names, then run it again.' };
  if (/ran longer than \d+ minutes/i.test(text)) return { kind: 'timeout', reason: 'It ran past its time limit and was stopped.', fix: 'Raise “Longest it may run” on the template, or split the batch into smaller jobs.' };
  for (const [re, kind, reason, fix] of RULES) { const m = re.exec(text); if (m) return { kind, reason: reason(m), fix: typeof fix === 'function' ? fix(m) : fix }; }
  return null;
}
module.exports = { explain };
