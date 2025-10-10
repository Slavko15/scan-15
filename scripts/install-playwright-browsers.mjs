import { spawn } from 'node:child_process';

const browsers = ['chromium', 'firefox', 'webkit'];

function run(command, args) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { stdio: 'inherit' });
    child.on('error', (error) => reject(error));
    child.on('close', (code) => {
      if (code === 0) {
        resolve();
      } else {
        reject(new Error(`${command} ${args.join(' ')} exited with code ${code}`));
      }
    });
  });
}

async function installWithDeps(targetBrowsers) {
  await run('npx', ['playwright', 'install', '--with-deps', ...targetBrowsers]);
}

async function installWithoutDeps(targetBrowsers) {
  await run('npx', ['playwright', 'install', ...targetBrowsers]);
}

(async () => {
  const isLinux = process.platform === 'linux';

  if (isLinux) {
    try {
      await installWithDeps(browsers);
      return;
    } catch (error) {
      console.warn('Playwright installation with system dependencies failed:', error.message);
      console.warn('Retrying without system dependencies. Install missing libraries manually if browsers fail to launch.');
      await installWithoutDeps(['chromium']);
      return;
    }
  }

  await installWithoutDeps(browsers);
})().catch((error) => {
  console.error('Failed to install Playwright browsers:', error);
  process.exitCode = 1;
});
