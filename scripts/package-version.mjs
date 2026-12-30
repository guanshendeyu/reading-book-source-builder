import path from 'node:path';

// package.json 的 version 会用于构建输出路径并触发递归删除；必须符合版本规则，且最终路径留在 dist 内。
// 普通版本允许严格 semver；安全补丁版本遵循“基础版本.MMDDHH”约定（月、日、时各两位，24 小时制）。
const SEMVER_RE = /^(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)(?:-[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/;
const SECURITY_PATCH_RE = /^(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(\d{2})(\d{2})(\d{2})$/;

export function isSupportedVersion(version) {
  if (typeof version !== 'string') return false;
  if (SEMVER_RE.test(version)) return true;
  const match = SECURITY_PATCH_RE.exec(version);
  if (!match) return false;
  const month = Number(match[1]);
  const day = Number(match[2]);
  const hour = Number(match[3]);
  // 无法完整校验闰年/月天数，但拒绝明显非法的月、日与 24 小时制小时（24 点应为次日 00 点）。
  return month >= 1 && month <= 12 && day >= 1 && day <= 31 && hour >= 0 && hour <= 23;
}

export function versionedDistPaths(root, version) {
  if (!isSupportedVersion(version)) {
    throw new Error(`无效的 package.json version（仅允许严格 semver 或基础版本.MMDDHH 安全补丁格式）: ${JSON.stringify(version)}`);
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
