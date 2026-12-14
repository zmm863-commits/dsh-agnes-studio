/**
 * 宿主能力层（第 33 层）：「有更新」徽标（标题栏 / 插件详情页 / 设置页）。
 *
 * 独立成层的原因：这些节点不是面板 React 树渲染的 —— 标题栏那枚是自愈式插入的
 * 原生 DOM（见 src/client/update-badge.tsx），详情页那枚挂在别的插件的槽位上。
 * 它们的类名全部以 `agnes-upd-` 开头，与面板内部任何一层都不重名，所以放在
 * 最后一层也不会覆盖别人的规则。
 *
 * ⚠ 注册：本文件需要由 lead 在 `src/client/styles.ts` 里挂上，见交付说明。
 */

/** 「有更新」徽标 + 展开面板的全部样式。 */
export const HOST_CSS = `
/* ── 设置页顶部的徽标行 ── */
.agnes-mcfg-update {
  display: block;
  min-height: 0;
  margin-bottom: 6px;
}
.agnes-mcfg-update:empty {
  display: none;
}
/* ── 槽位占位：详情页/设置页里只用来装节点，自身不占视觉空间 ── */
[data-dsh-agnes-studio] .agnes-upd-slot,
.agnes-upd-slot {
  display: inline-flex;
  align-items: center;
}

/* ── 徽标容器：定位锚点，展开面板从它下面弹出 ── */
.agnes-upd {
  position: relative;
  display: inline-flex;
  align-items: center;
  margin-left: 6px;
  font-size: 11px;
  line-height: 1;
  vertical-align: middle;
}

/* ── chip：紧挨版本号的那枚「x.y.z 可用」 ── */
.agnes-upd-chip {
  appearance: none;
  border: 1px solid rgba(126, 224, 168, 0.45);
  background: rgba(126, 224, 168, 0.14);
  color: #7ee0a8;
  border-radius: 999px;
  padding: 3px 8px;
  font: inherit;
  font-size: 11px;
  font-weight: 600;
  letter-spacing: 0.02em;
  cursor: pointer;
  white-space: nowrap;
  transition: background 0.15s ease, border-color 0.15s ease;
}
.agnes-upd-chip:hover {
  background: rgba(126, 224, 168, 0.24);
  border-color: rgba(126, 224, 168, 0.75);
}
.agnes-upd-chip:focus-visible {
  outline: 2px solid rgba(126, 224, 168, 0.65);
  outline-offset: 1px;
}

/* ── 展开面板：CHANGELOG 前几行 + 复制更新命令 ── */
.agnes-upd-detail {
  position: absolute;
  top: calc(100% + 8px);
  right: 0;
  z-index: 60;
  display: block;
  width: 320px;
  max-width: 80vw;
  padding: 10px 12px;
  border: 1px solid rgba(255, 255, 255, 0.14);
  border-radius: 12px;
  background: rgba(18, 22, 32, 0.97);
  box-shadow: 0 12px 32px rgba(0, 0, 0, 0.45);
  text-align: left;
  white-space: normal;
}
.agnes-upd-detail[hidden] {
  display: none;
}

.agnes-upd-body {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.agnes-upd-title {
  color: #eef0f7;
  font-size: 12px;
  font-weight: 600;
}

.agnes-upd-changelog {
  margin: 0;
  padding: 8px;
  max-height: 168px;
  overflow: auto;
  border-radius: 8px;
  background: rgba(255, 255, 255, 0.05);
  color: #b9c3d6;
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  font-size: 11px;
  line-height: 1.6;
  white-space: pre-wrap;
  word-break: break-word;
}

.agnes-upd-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
}

.agnes-upd-btn {
  appearance: none;
  display: inline-flex;
  align-items: center;
  gap: 4px;
  border: 1px solid rgba(255, 255, 255, 0.18);
  background: rgba(255, 255, 255, 0.06);
  color: #eef0f7;
  border-radius: 8px;
  padding: 5px 10px;
  font: inherit;
  font-size: 11px;
  cursor: pointer;
  text-decoration: none;
}
.agnes-upd-btn:hover {
  background: rgba(255, 255, 255, 0.12);
}
.agnes-upd-btn-primary {
  border-color: rgba(126, 224, 168, 0.55);
  background: rgba(126, 224, 168, 0.18);
  color: #7ee0a8;
}

.agnes-upd-cmd {
  flex: 1 1 100%;
  padding: 6px 8px;
  border-radius: 8px;
  background: rgba(0, 0, 0, 0.35);
  color: #9fb0cc;
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  font-size: 11px;
  word-break: break-all;
}

/* 标题栏空间紧张：chip 再瘦一点，避免把关闭按钮挤出去。 */
[data-dsh-agnes-studio] .agnes-titlebar .agnes-upd {
  margin-left: 4px;
}
[data-dsh-agnes-studio] .agnes-titlebar .agnes-upd-chip {
  padding: 2px 6px;
  font-size: 10px;
}
`
