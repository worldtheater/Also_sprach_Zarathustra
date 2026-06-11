# 有声书《查拉图斯特拉如是说》

分享自制有声书，献给喜欢听书的朋友们。

## 在线预览

```text
https://worldtheater.github.io/Also_sprach_Zarathustra/
```

## 仓库边界

这个仓库只保存静态网站本身和网站运行所需的发布资产：

- `index.html`
- `app.js`
- `styles.css`
- `public/audio/`: 每篇独立 MP3
- `public/raw/`: 页面展示的原始文本
- `public/data/book.json`: 网站数据清单
- `public/data/alignments/`: 每篇字符级同步数据
- `public/fonts/`: 自托管字体

音频制作、forced alignment、封面、视频、资产导出等制作流程属于有声书制作器仓库，不放在这里。

## 本地预览

```bash
npm run serve
```

然后访问 `http://localhost:4173`。

## 检查

```bash
npm run verify:static
```

该检查会确认网站清单、文本、音频和同步数据都存在且结构有效。

## 手动调整字的时间

页面读取的是 `public/data/alignments/<chapter>.sync.json`。如果要长期保留某个字的时间修正，应在有声书制作器仓库或源素材目录中调整 alignment 源数据，再重新导出静态站资产；这里的文件只作为最终网站资产保存。

## 字体

页面正文使用仓库内自托管的 `Noto Serif SC` regular webfont：

```text
public/fonts/noto-serif-sc/
```

该字体来自 Google Fonts，按 SIL Open Font License 1.1 分发。字体目录内保留了 `OFL.txt` 和 `NOTICE.md`。

## 版权

书本文字源自网络，此处仅做学习分享用，如有条件请支持正版。
