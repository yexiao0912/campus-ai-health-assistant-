// 校康 AI · 便携版服务（零依赖，只需要 Node.js）
import http from 'node:http'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { exec } from 'node:child_process'

const root = path.dirname(fileURLToPath(import.meta.url))
const dist = path.join(root, 'dist')
const port = Number(process.env.PORT) || 8080

function loadEnv() {
  const file = path.join(root, '.env')
  if (!fs.existsSync(file)) return
  for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
    const match = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/)
    if (match && !process.env[match[1]]) process.env[match[1]] = match[2].replace(/^["']|["']$/g, '')
  }
}
loadEnv()

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.woff2': 'font/woff2',
  '.ico': 'image/x-icon'
}

function readBody(req, limit = 12 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    let size = 0
    const chunks = []
    req.on('data', chunk => {
      size += chunk.length
      if (size > limit) { reject(new Error('BODY_TOO_LARGE')); req.destroy(); return }
      chunks.push(chunk)
    })
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')))
    req.on('error', reject)
  })
}

function buildMessages(feature, payload) {
  if (feature === 'sleep') {
    return [
      { role: 'system', content: '你是大学生校园作息健康助手。根据用户的课程、入睡、起床、午睡和睡眠质量，提供温和、可执行、非医疗化的作息建议。只输出 JSON：{"summary":"80字内中文总结","suggestions":["三条建议，每条45字内，结合早八、课间和宿舍场景"]}。不要输出 Markdown，不要诊断疾病。' },
      { role: 'user', content: JSON.stringify(payload) }
    ]
  }
  if (feature === 'diet') {
    const text = `请分析这次${payload.mealTime || '正餐'}。目标：${payload.goalName || payload.goal}；文字：${payload.meal || '无'}；菜品：${(payload.dishes || []).join('、') || '请从图片识别'}。输出适合大学食堂的下一餐建议，窗口名称使用通用示例，不虚构真实学校数据。`
    return [
      { role: 'system', content: '你是校园饮食营养助手。识别菜品并估算营养。只输出 JSON：{"dishes":["菜品"],"score":0到100整数,"nutrition":{"kcal":整数,"protein":克数整数,"carb":克数整数,"fat":克数整数,"veg":蔬菜占比0到100整数},"summary":"90字内总结","advice":["三条30字内可执行建议"],"recommendation":{"window":"如 一楼·家常套餐窗口","title":"具体菜品组合","reason":"结合目标的原因","kcal":"约 500 kcal","tags":["两个短标签"]}}。不得诊断或建议极端节食。不要输出 Markdown。' },
      { role: 'user', content: payload.photo ? [{ type: 'text', text }, { type: 'image_url', image_url: { url: payload.photo } }] : text }
    ]
  }
  const history = Array.isArray(payload.history) ? payload.history.slice(-10) : []
  return [
    { role: 'system', content: '你是“校康AI”的大学校园情绪树洞。用温暖、自然、不夸张的中文回应。先准确共情并回应用户刚说的事，再给出一个教室、宿舍、课间或校园里可执行的小行动。每次100至180字，分两段，避免说教、机械句式和连续提问。只提供情绪舒缓，不作心理或医学诊断。若用户涉及自伤或轻生，优先鼓励立即联系可信任的人、学校心理中心及当地紧急援助。' },
    ...history.map(item => ({ role: item.role, content: String(item.content).slice(0, 2000) })),
    { role: 'user', content: String(payload.message || '').slice(0, 3000) }
  ]
}

async function handleAI(req, res) {
  const { feature, payload } = JSON.parse(await readBody(req))
  if (!['sleep', 'diet', 'mood'].includes(feature)) return json(res, 400, { error: 'Unsupported feature' })
  if (!process.env.AI_API_KEY) return json(res, 503, { error: 'AI not configured', fallback: true })

  const baseUrl = (process.env.AI_BASE_URL || 'https://ark.cn-beijing.volces.com/api/v3').replace(/\/$/, '')
  const body = {
    model: process.env.AI_MODEL || 'doubao-seed-1-6-250615',
    messages: buildMessages(feature, payload || {}),
    temperature: feature === 'mood' ? 0.75 : 0.35
  }
  if (feature !== 'mood') body.response_format = { type: 'json_object' }

  try {
    const upstream = await fetch(`${baseUrl}/chat/completions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${process.env.AI_API_KEY}` },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(45000)
    })
    if (!upstream.ok) {
      console.error('AI 接口返回异常：', upstream.status, (await upstream.text()).slice(0, 300))
      return json(res, 502, { error: 'AI provider failed', fallback: true })
    }
    const data = await upstream.json()
    const content = data.choices?.[0]?.message?.content
    if (!content) return json(res, 502, { error: 'Empty response', fallback: true })
    if (feature === 'mood') return json(res, 200, { result: content.trim(), source: 'ai' })
    try {
      const cleaned = content.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '')
      return json(res, 200, { result: JSON.parse(cleaned), source: 'ai' })
    } catch {
      return json(res, 502, { error: 'Invalid JSON', fallback: true })
    }
  } catch (error) {
    console.error('AI 请求失败：', error.message)
    return json(res, 502, { error: 'AI request failed', fallback: true })
  }
}

function json(res, status, data) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' })
  res.end(JSON.stringify(data))
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`)
  try {
    if (url.pathname === '/api/health') return json(res, 200, { ok: true, aiConfigured: Boolean(process.env.AI_API_KEY) })
    if (url.pathname === '/api/ai' && req.method === 'POST') return await handleAI(req, res)

    let filePath = path.join(dist, decodeURIComponent(url.pathname))
    if (!filePath.startsWith(dist)) return json(res, 403, { error: 'Forbidden' })
    if (!fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) filePath = path.join(dist, 'index.html')
    res.writeHead(200, { 'Content-Type': MIME[path.extname(filePath)] || 'application/octet-stream' })
    fs.createReadStream(filePath).pipe(res)
  } catch (error) {
    console.error(error)
    json(res, 500, { error: 'Server error' })
  }
})

server.listen(port, '0.0.0.0', () => {
  const address = `http://localhost:${port}`
  console.log('')
  console.log('  校康 AI 已启动')
  console.log(`  本机访问：${address}`)
  console.log(`  AI 状态：${process.env.AI_API_KEY ? '已连接大模型' : '本地演示模式（可在 .env 填写密钥）'}`)
  console.log('  关闭此窗口即可停止服务')
  console.log('')
  if (process.platform === 'win32' && process.env.NO_OPEN !== '1') exec(`start "" "${address}"`)
})
