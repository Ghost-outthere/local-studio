// Build a code-signed installer.
//   CSC_LINK          path to a .pfx/.p12 (or base64 / https URL)   [default: the self-signed test cert]
//   CSC_KEY_PASSWORD  its password                                  [default: read next to the test cert]
//   LS_PUBLISHER_NAME exact certificate subject CN to pin. When set, installed copies only accept updates signed by
//                     that publisher. Leave unset for the self-signed test cert (it isn't trusted on other PCs, so
//                     pinning it would block updates there).
const fs = require('fs'), os = require('os'), path = require('path'), { spawnSync } = require('child_process');
const dir = path.join(os.homedir(), '.local-studio-signing');
const env = { ...process.env };
if (!env.CSC_LINK) {
  env.CSC_LINK = path.join(dir, 'local-studio-test.pfx');
  if (!fs.existsSync(env.CSC_LINK)) { console.error('No certificate: set CSC_LINK and CSC_KEY_PASSWORD.'); process.exit(1); }
  console.log('Signing with the self-signed TEST certificate (not trusted by other PCs).');
}
if (!env.CSC_KEY_PASSWORD && fs.existsSync(path.join(dir, 'pfx-password.txt'))) env.CSC_KEY_PASSWORD = fs.readFileSync(path.join(dir, 'pfx-password.txt'), 'utf8').trim();
env.CSC_IDENTITY_AUTO_DISCOVERY = 'false';
const args = ['electron-builder', '--win', 'nsis', '--x64'];
if (env.LS_PUBLISHER_NAME) args.push(`-c.win.signtoolOptions.publisherName=${env.LS_PUBLISHER_NAME}`);
const r = spawnSync('npx', args, { stdio: 'inherit', env, shell: true });
process.exit(r.status ?? 1);
