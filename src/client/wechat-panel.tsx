/**
 * 微信公众号 + 本地文件面板
 * 功能：公众号文章生成、排版、发布、本地文件管理
 */

import { React, useState, useCallback, useEffect, createElement } from './react-shim.ts'
import { StudioSplit } from './split-layout.tsx'
import { t } from './i18n.ts'

// ─── 类型定义 ──────────────────────────────────────────────────────────────

interface WechatArticle {
  id: string
  title: string
  content: string
  author: string
  status: 'draft' | 'published'
  created_at: number
  updated_at: number
}

interface LocalFile {
  name: string
  size: number
  mtime: string
  type: 'file' | 'dir'
}

// ─── API 调用 ──────────────────────────────────────────────────────────────

const API_WECHAT = '/agnes-studio/api/wechat'
const API_LOCALFILES = '/agnes-studio/api/localfiles'

async function apiCall<T>(baseUrl: string, method: string, path: string, body?: unknown): Promise<T> {
  const resp = await fetch(`${baseUrl}${path}`, {
    method,
    headers: { 'Content-Type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
  })
  const data = await resp.json().catch(() => ({}))
  if (!resp.ok || data?.error) throw new Error(data?.error || t('请求失败（HTTP {0}）', [resp.status]))
  return data as T
}

// ─── 组件 ──────────────────────────────────────────────────────────────────

export function WechatPanel() {
  const [activeTab, setActiveTab] = useState<'wechat' | 'localfiles'>('wechat')

  return createElement('div', { className: 'wechat-page' },
    // 标题
    createElement('div', { className: 'wechat-header' },
      createElement('h3', null, t('微信公众号 + 本地文件')),
      createElement('p', { className: 'wechat-desc' }, t('公众号文章生成 + 本地文件管理')),
    ),

    // 页签切换
    createElement('div', { className: 'wechat-tabs' },
      createElement('button', {
        className: `wechat-tab ${activeTab === 'wechat' ? 'active' : ''}`,
        onClick: () => setActiveTab('wechat'),
      }, t('微信公众号')),
      createElement('button', {
        className: `wechat-tab ${activeTab === 'localfiles' ? 'active' : ''}`,
        onClick: () => setActiveTab('localfiles'),
      }, t('本地文件')),
    ),

    // 内容
    activeTab === 'wechat'
      ? createElement(WechatArticlePanel)
      : createElement(LocalfilesPanel),
  )
}

// ─── 微信公众号面板 ────────────────────────────────────────────────────────

function WechatArticlePanel() {
  const [title, setTitle] = useState('')
  const [content, setContent] = useState('')
  const [author, setAuthor] = useState('')
  const [articles, setArticles] = useState<WechatArticle[]>([])
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')

  // 公众号凭据（AppID 明文回显；AppSecret 只显示是否已配置，不回传明文）
  const [appid, setAppid] = useState('')
  const [secret, setSecret] = useState('')
  const [hasSecret, setHasSecret] = useState(false)
  const [savingConfig, setSavingConfig] = useState(false)
  const [configSaved, setConfigSaved] = useState(false)

  const loadConfig = useCallback(async () => {
    try {
      const d = await apiCall<{ appid: string; has_secret: boolean }>(API_WECHAT, 'GET', '/config')
      setAppid(d.appid || '')
      setHasSecret(Boolean(d.has_secret))
    } catch { /* 配置接口不可用时不阻塞主流程 */ }
  }, [])

  useEffect(() => { void loadConfig() }, [loadConfig])

  const handleSaveConfig = useCallback(async () => {
    setSavingConfig(true)
    setError('')
    try {
      const d = await apiCall<{ has_secret: boolean }>(API_WECHAT, 'POST', '/config', { appid, secret })
      setHasSecret(Boolean(d.has_secret))
      setSecret('')
      setConfigSaved(true)
      setTimeout(() => setConfigSaved(false), 2500)
    } catch (e) {
      setError(e instanceof Error ? e.message : t('保存配置失败'))
    } finally {
      setSavingConfig(false)
    }
  }, [appid, secret])

  // 加载文章列表
  const loadArticles = useCallback(async () => {
    try {
      const data = await apiCall<{ articles: WechatArticle[] }>(API_WECHAT, 'GET', '/list')
      setArticles(data.articles)
    } catch (e) {
      setError(e instanceof Error ? e.message : t('加载失败'))
    }
  }, [])

  // 生成文章
  const handleGenerate = useCallback(async () => {
    if (!title.trim()) {
      setError(t('请输入主题'))
      return
    }

    setLoading(true)
    setError('')

    try {
      // 正文留空 = 让模型按主题写；填了正文 = 当作草稿存下来（不花模型调用）
      await apiCall(API_WECHAT, 'POST', '/article', {
        topic: title.trim(),
        title: title.trim(),
        content: content.trim() === '' ? undefined : content,
        author,
      })
      await loadArticles()
      setTitle('')
      setContent('')
    } catch (e) {
      setError(e instanceof Error ? e.message : t('生成失败'))
    } finally {
      setLoading(false)
    }
  }, [title, content, author, loadArticles])

  // 发布文章
  const handlePublish = useCallback(async (id: string) => {
    try {
      await apiCall(API_WECHAT, 'POST', '/publish', { id })
      await loadArticles()
    } catch (e) {
      setError(e instanceof Error ? e.message : t('发布失败'))
    }
  }, [loadArticles])

  return createElement(StudioSplit, {
    title: t('公众号文章'),
    desc: t('留空正文则由 AI 按主题写；填了正文就按原样存稿。'),
    params: [
    error && createElement('div', { className: 'wechat-error' }, error),

    // 公众号凭据配置 —— 此前整块缺失，没有任何输入 AppID 的地方
    createElement('div', { className: 'wechat-section' },
      createElement('h4', null, t('公众号配置')),
      createElement('p', { className: 'wechat-desc' },
        t('填写微信公众平台的 AppID / AppSecret（保存在本机插件数据目录，AppSecret 不回传明文）。')),
      createElement('div', { className: 'wechat-form' },
        createElement('label', { className: 'wechat-label' },
          'AppID',
          createElement('input', {
            type: 'text',
            value: appid,
            onChange: (e: React.ChangeEvent<HTMLInputElement>) => setAppid(e.target.value),
            placeholder: t('wx 开头的 AppID'),
          }),
        ),
        createElement('label', { className: 'wechat-label' },
          hasSecret ? t('AppSecret（已配置，留空则不修改）') : 'AppSecret',
          createElement('input', {
            type: 'password',
            value: secret,
            onChange: (e: React.ChangeEvent<HTMLInputElement>) => setSecret(e.target.value),
            placeholder: hasSecret ? t('已保存，如需更换请输入新的') : t('公众号 AppSecret'),
          }),
        ),
        createElement('div', { className: 'wechat-actions' },
          createElement('button', {
            className: 'wechat-btn wechat-btn-primary',
            onClick: handleSaveConfig,
            disabled: savingConfig || (!appid.trim() && !secret.trim()),
          }, savingConfig ? t('保存中…') : t('保存配置')),
          hasSecret
            ? createElement('span', { className: 'wechat-badge wechat-badge-published' }, t('凭据已就绪'))
            : createElement('span', { className: 'wechat-badge wechat-badge-draft' }, t('尚未配置')),
          configSaved && createElement('span', { className: 'wechat-badge wechat-badge-published' }, t('已保存')),
        ),
      ),
    ),

    // 输入区域
    createElement('div', { className: 'wechat-section' },
      createElement('h4', null, t('生成文章')),
      createElement('div', { className: 'wechat-form' },
        createElement('label', { className: 'wechat-label' },
          t('标题'),
          createElement('input', { type: 'text', value: title, onChange: (e: React.ChangeEvent<HTMLInputElement>) => setTitle(e.target.value), placeholder: t('主题或标题（留空正文则由 AI 写）') }),
        ),
        createElement('label', { className: 'wechat-label' },
          t('作者'),
          createElement('input', { type: 'text', value: author, onChange: (e: React.ChangeEvent<HTMLInputElement>) => setAuthor(e.target.value), placeholder: t('作者名称') }),
        ),
        createElement('label', { className: 'wechat-label' },
          t('内容'),
          createElement('textarea', {
            value: content,
            onChange: (e: React.ChangeEvent<HTMLTextAreaElement>) => setContent(e.target.value),
            placeholder: t('正文（留空则由 AI 按主题写；填了就按原样存稿）'),
            rows: 8,
          }),
        ),
        createElement('button', {
          className: 'wechat-btn wechat-btn-primary',
          onClick: handleGenerate,
          disabled: loading || !title.trim(),
        }, loading ? t('生成中...') : t('生成文章')),
      ),
    ),

    ],
    children: [
    // 文章列表
    createElement('div', { className: 'wechat-section' },
      createElement('h4', null, t('文章列表')),
      articles.length === 0
        ? createElement('p', { className: 'wechat-empty' }, t('暂无文章'))
        : createElement('div', { className: 'wechat-article-list' },
            articles.map(article =>
              createElement('div', { key: article.id, className: 'wechat-article-item' },
                createElement('div', { className: 'wechat-article-info' },
                  createElement('span', { className: 'wechat-article-title' }, article.title),
                  createElement('span', { className: 'wechat-article-author' }, article.author),
                  createElement('span', { className: `wechat-badge wechat-badge-${article.status}` },
                    article.status === 'published' ? t('已发布') : t('草稿')),
                ),
                createElement('div', { className: 'wechat-article-actions' },
                  article.status === 'draft' && createElement('button', {
                    className: 'wechat-btn wechat-btn-small',
                    onClick: () => handlePublish(article.id),
                  }, t('发布')),
                ),
              )
            ),
          ),
    ),
    ],
  })
}

// ─── 本地文件面板 ──────────────────────────────────────────────────────────

function LocalfilesPanel() {
  const [files, setFiles] = useState<LocalFile[]>([])
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')

  // 加载文件列表
  const loadFiles = useCallback(async () => {
    setLoading(true)
    try {
      const data = await apiCall<{ files: LocalFile[] }>(API_LOCALFILES, 'GET', '/list')
      setFiles(data.files)
    } catch (e) {
      setError(e instanceof Error ? e.message : t('加载失败'))
    } finally {
      setLoading(false)
    }
  }, [])

  // 上传文件
  const handleUpload = useCallback(async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0]
    if (!file) return

    try {
      const content = await file.text()
      await apiCall(API_LOCALFILES, 'POST', '/upload', { filename: file.name, content })
      await loadFiles()
    } catch (err) {
      setError(err instanceof Error ? err.message : t('上传失败'))
    }
  }, [loadFiles])

  // 删除文件
  const handleDelete = useCallback(async (name: string) => {
    try {
      await fetch(`${API_LOCALFILES}/file/${name}`, { method: 'DELETE' })
      await loadFiles()
    } catch (err) {
      setError(err instanceof Error ? err.message : t('删除失败'))
    }
  }, [loadFiles])

  return createElement('div', { className: 'localfiles-panel' },
    error && createElement('div', { className: 'localfiles-error' }, error),

    // 上传区域
    createElement('div', { className: 'localfiles-section' },
      createElement('h4', null, t('上传文件')),
      createElement('div', { className: 'localfiles-form' },
        createElement('label', { className: 'localfiles-label' },
          t('选择文件'),
          createElement('input', { type: 'file', onChange: handleUpload }),
        ),
      ),
    ),

    // 文件列表
    createElement('div', { className: 'localfiles-section' },
      createElement('h4', null, t('文件列表')),
      files.length === 0
        ? createElement('p', { className: 'localfiles-empty' }, t('暂无文件'))
        : createElement('div', { className: 'localfiles-list' },
            files.map(file =>
              createElement('div', { key: file.name, className: 'localfiles-item' },
                createElement('span', { className: 'localfiles-name' }, file.name),
                createElement('span', { className: 'localfiles-size' }, `${(file.size / 1024).toFixed(1)} KB`),
                createElement('span', { className: 'localfiles-mtime' }, file.mtime),
                createElement('button', {
                  className: 'localfiles-btn localfiles-btn-danger',
                  onClick: () => handleDelete(file.name),
                }, '🗑'),
              )
            ),
          ),
    ),
  )
}
