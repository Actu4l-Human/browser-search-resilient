import { createHash } from 'node:crypto';
import { accessSync, constants, createReadStream, existsSync } from 'node:fs';
import { env } from 'node:process';
import { confirmPaths, DefaultAddons, maybeDownloadAddons } from 'camoufox-js/dist/addons.js';
import { downloadMMDB } from 'camoufox-js/dist/locale.js';
import { CamoufoxFetcher, getPath, INSTALL_DIR, installedVerStr, launchPath } from 'camoufox-js/dist/pkgman.js';

const version = env.CAMOUFOX_BROWSER_VERSION;
const digests = {
  x86_64: '924f3109ccd6d47cd6a0384d67a345fadf975d48b6319f8dbbd5954c588982bd',
  arm64: '3a105a2fc929e80a79b4b7fce2c93ed62c4fb2c877f3c1ed2a5d66a1c4fe968f',
};

// Keep the pinned client's version checks, cache layout and permissions, but
// never ask GitHub to select the latest release for this image.
class PinnedBrowser extends CamoufoxFetcher {
  async getAsset() {
    if (!version || !digests[this.arch]) throw new Error(`Missing Camoufox pin for ${this.arch}`);
    const name = `camoufox-${version}-lin.${this.arch}.zip`;
    const asset = this.checkAsset({
      name,
      browser_download_url: `https://github.com/daijro/camoufox/releases/download/v${version}/${name}`,
    });
    if (!asset) throw new Error(`Unsupported Camoufox asset: ${name}`);
    return asset;
  }

  async extractZip(archive) {
    const hash = createHash('sha256');
    for await (const chunk of createReadStream(archive)) hash.update(chunk);
    if (hash.digest('hex') !== digests[this.arch]) throw new Error(`Camoufox checksum mismatch for ${this.arch}`);
    await super.extractZip(archive);
  }
}

// install() removes an existing cache. Only run against a fresh build layer.
if (existsSync(INSTALL_DIR)) throw new Error(`Refusing to replace existing browser cache: ${INSTALL_DIR}`);
await new PinnedBrowser().install();
if (installedVerStr() !== version) throw new Error(`Expected Camoufox ${version}, got ${installedVerStr()}`);
accessSync(launchPath(), constants.X_OK);
accessSync(getPath('properties.json'), constants.R_OK);

// The running sidecar has no direct network route for these downloads.
await downloadMMDB();
await maybeDownloadAddons(DefaultAddons);
confirmPaths(Object.keys(DefaultAddons).map((name) => getPath(`addons/${name}`)));
