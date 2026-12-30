import path from 'node:path';

// package.json 的 version 会用于构建输出路径并触发递归删除；必须是严格的 semver，且最终路径留在 dist 内。
export const PACKAGE_VERSION_RE = /^(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)(?:-[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/;

export function versionedDistPaths(root, version) {
  if (typeof version !== 'string' || !PACKAGE_VERSION_RE.test(version)) {
    throw new Error(`无效的 package.json version（仅允许严格 semver）: ${JSON.stringify(version)}`);
  }
  const dist = path.resolve(root, 'dist');
  const target = path.resolve(dist, `书源小助手-${version}`);
  const zipFile = path.resolve(dist, `booksource-pilot-${version}-win32-x64.zip`);
  const shaFile = `${zipFile}.sha256`;
  for (const candidate of [target, zipFile, shaFile]) {
    if (candidate === dist || !candidate.startsWith(dist + path.sep)) {
      throw new Error(`构建输出路径越界：${candidate}`);
    }
  }
  return { dist, target, zipFile, shaFile };
}
