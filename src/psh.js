// Commands for Windows PowerShell, and what they print. By itself it answers in the old code page of the console: “März” and “€” come
// back broken, and a model that reads a file name like that never finds the file again
const { StringDecoder } = require('string_decoder');
const ready = (command) => 'try { [Console]::OutputEncoding = $OutputEncoding = [Text.UTF8Encoding]::new($false) } catch {}\n' + command; // a line of its own: messages about an error show the line with the error
const env = (more) => ({ PYTHONIOENCODING: 'utf-8', ...process.env, ...more }); // older Pythons print in yet another code page
const reader = () => { const d = new StringDecoder('utf8'); return (b) => d.write(b); }; // a sign can be cut in two between two pieces. One reader for each stream
module.exports = { ready, env, reader };
