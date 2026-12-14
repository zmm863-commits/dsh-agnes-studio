/**
 * 壳层与入口（第 32 层）：停靠模式、侧栏入口、官方布局服务对接。
 *
 * 独立成层的原因：这一层的样式只服务「面板怎么挂在 DSH 里」，与面板内部的
 * 15 个页面无关。停靠模式要在浮层与停靠两套壳之间切换，视觉差异（贴边、去圆角、
 * 侧栏图标行）都集中在这里，改一处即可，不必去翻内部页面的层叠规则。
 *
 * 层叠位置：styles.ts 把本层拼在**最后**，所以同优先级下这里的规则赢 ——
 * 这正是停靠模式需要的（它要盖掉 01-tokens 的浮层定位与 01 的尺寸档位）。
 */

/**
 * 停靠模式（main 面板）下的面板外框：贴边、去圆角、去大阴影。
 *
 * 【选择器为什么是后代而不是同元素】
 * `[data-ag-dock="main"]` 挂在**座位的容器**上（seat.tsx），面板根节点
 * `[data-dsh-agnes-studio]` 由 panel.tsx 渲染，壳这边改不到它的属性。
 * 后代选择器在 DOM 插进去的那一帧就命中，不会有「先按浮层定位、再跳到停靠
 * 位置」的一帧闪烁；同元素选择器则必须等 effect 里补写属性。
 *
 * 【为什么要 !important】
 * 标题栏可拖拽：panel.tsx 会往面板根节点写 inline 的 left/top/transform。
 * 作者样式里的 !important 优先级高于**非 important 的 inline 声明**，所以这一组
 * 能把拖拽写进去的位置按住（停靠页不该被拖走）。不加的话，停靠态拖一下标题栏
 * 面板就错位了，而且是永久的（inline 样式不会自己清掉）。
 */
export const DOCK_MODE_CSS = `
/* 停靠模式：面板是 DSH 主区的一个页面，不再是浮层 —— 不该有浮层的圆角与投影 */
[data-ag-dock="main"] > [data-dsh-agnes-studio-frame] {
  width: 100%;
  height: 100%;
  min-width: 0;
  min-height: 0;
}

[data-ag-dock="main"] [data-dsh-agnes-studio] {
  position: relative !important;
  inset: auto !important;
  transform: none !important;
  width: 100% !important;
  height: 100% !important;
  max-width: none;
  max-height: none;
  margin: 0;
  border-radius: 0;
  border: none;
  box-shadow: none;
  animation: none;
  z-index: auto;
}

/* 停靠态主区比浮层窄（视口减去侧栏），而 dock 的导航与右侧按钮组都是 flex: 0 0 auto —— 内容一多就把「生成」推出面板外。2026-12-14 真机实测：
   1280 视口下停靠面板 1000px 宽，dock 内容 1032px，「生成」被裁掉一半。
   导航自己能横向滚动，所以让它吃掉剩余空间并可收缩；右侧按钮组保持不收缩、
   靠右定位 —— 主操作永远不能是需要滚动才够得到的东西。 */
[data-ag-dock="main"] .agnes-dock-wrap {
  justify-content: stretch;
  padding-right: 10px;
}
[data-ag-dock="main"] .agnes-rail {
  flex: 1 1 auto;
  min-width: 0;
  max-width: none;
}
[data-ag-dock="main"] .agnes-dock-primary {
  flex: 0 0 auto;
  margin-left: auto;
}

/* 尺寸档位（紧凑/标准/全屏）只对浮层有意义：停靠态永远铺满主区。
   留着这个按钮会是个点了没反应的死控件，直接藏掉。 */
[data-ag-dock="main"] .agnes-size-toggle {
  display: none;
}

/* 标题栏上的「显示方式：浮层 / 停靠」开关 —— 停靠态点亮。
   按钮复用 .agnes-size-toggle 的观感（它就排在旁边，两个胶囊要长得像一家），
   这里只补「当前是不是停靠」这一件事：用户必须能一眼看出面板现在是浮层还是
   整页，否则切完模式会以为面板消失了。
   选择器带上 [data-dsh-agnes-studio] 是为了压过 17-spec / 14-spatial 里
   同优先级的 .agnes-size-toggle 规则（同优先级下靠后生效，本层在最后）。 */
[data-dsh-agnes-studio] .agnes-mount-toggle[data-ag-mount="dock"] {
  border-color: var(--ag-accent, #0891b2);
  font-weight: 600;
}
`

/** 侧栏入口行（走官方 `sidebar.panellist` 注册时的外观）。 */
export const SIDEBAR_ENTRY_CSS = `
/* 宿主主题变量由外壳提供，这里绝不再用面板私有的 --ag-*（侧栏在面板之外） */
[data-dsh-sidebar-entry][data-plugin="dsh-agnes-studio"] {
  display: flex;
  align-items: center;
  gap: 8px;
}

/* 官方图标行里我们的字形（seat.tsx 的 AgnesPanelIcon）。
   16/18 的边长由侧栏传进来、行内的垂直居中由侧栏的 .panelGlyph 负责，
   这里只保证字形不被 flex 拉伸、也不参与行盒基线计算。 */
[data-dsh-agnes-panel-icon] {
  flex: none;
  line-height: 0;
}
`
