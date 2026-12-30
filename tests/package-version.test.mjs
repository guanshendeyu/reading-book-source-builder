import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { versionedDistPaths, isSupportedVersion } from '../scripts/package-version.mjs';

test('构建输出路径：严格 semver 且始终位于 dist 内', () => {
  const root = 'C:/tmp/pilot-repo';
  const dist = path.resolve(root, 'dist');
  const ok = versionedDistPaths(root, '1.0.3');
  assert.equal(ok.dist, dist);
  assert.equal(ok.target, path.resolve(dist, '书源小助手-1.0.3'));
  assert.equal(ok.zipFile, path.resolve(dist, 'booksource-pilot-1.0.3-win32-x64.zip'));
  assert.equal(ok.shaFile, `${ok.zipFile}.sha256`);
  for (const value of [ok.target, ok.zipFile, ok.shaFile]) {
    assert.ok(value.startsWith(dist + path.sep));
  }
  assert.ok(versionedDistPaths(root, '1.0.3-rc.1+build.5').target.startsWith(dist + path.sep));
  const security = versionedDistPaths(root, '1.0.3.123019');
  assert.equal(security.target, path.resolve(dist, '书源小助手-1.0.3.123019'));
  assert.equal(security.zipFile, path.resolve(dist, 'booksource-pilot-1.0.3.123019-win32-x64.zip'));
  assert.ok(security.shaFile.startsWith(dist + path.sep));

  for (const bad of ['../../outside', '..\\..\\outside', '1.0.3/../../outside', '1.0.3\\..\\outside', 'v1.0.3', '1.0', '01.0.3', '', '1.0.3 ', '1.0.3\n../x', null, 123,
    '1.0.3.133019', '1.0.3.003019', '1.0.3.123024', '1.0.3.12301', '1.0.3.1230199', '1.0.3.123019../x', '1.0.3.12a019']) {
    assert.throws(() => versionedDistPaths(root, bad), /无效的 package.json version|构建输出路径越界/, JSON.stringify(bad));
  }
  assert.equal(isSupportedVersion('1.0.3.123019'), true);
  assert.equal(isSupportedVersion('1.0.3.123000'), true);
  assert.equal(isSupportedVersion('1.0.3.133019'), false);
  assert.equal(isSupportedVersion('1.0.3.123024'), false);
});
