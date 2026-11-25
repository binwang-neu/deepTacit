/** Short-lived ingestion workers keep filesystem hashing and parsing off the HTTP event loop. */
import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads'
import { inventory, parseMaterial } from './index.ts'
import type { Material } from '../execution/types.ts'
type Task = { kind: 'inventory'; directory: string; blobs: string } | { kind: 'parse'; source: Material; blobs: string }
if (!isMainThread && parentPort) {
  const task = workerData as Task
  const controller = new AbortController()
  parentPort.once('message', message => { if (message?.abort) controller.abort() })
  try {
    const result = task.kind === 'inventory' ? inventory(task.directory, task.blobs)
      : await parseMaterial(task.source, task.blobs, controller.signal)
    parentPort.postMessage({ result })
  } catch { parentPort.postMessage({ failed: true }) }
}
export function ingestWorker<T>(task: Task, signal: AbortSignal): Promise<T> {
  signal.throwIfAborted()
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL('./worker.ts', import.meta.url), { workerData: task })
    let settled = false
    const finish = (result: T | undefined, error?: Error, aborting = false) => {
      if (settled) return
      settled = true; clearTimeout(timer); signal.removeEventListener('abort', abort)
      if (aborting && task.kind === 'parse') {
        worker.postMessage({ abort: true })
        setTimeout(() => { void worker.terminate() }, 1000).unref()
      } else void worker.terminate()
      if (error) reject(error); else resolve(result!)
    }
    const abort = () => finish(undefined, new Error('调查已停止。'), true)
    const timer = setTimeout(() => finish(undefined, new Error('材料处理超时；检查点已保留。'), true), 180000)
    signal.addEventListener('abort', abort, { once: true })
    worker.once('message', message => message.failed ? finish(undefined, new Error('材料处理失败：依赖不可用、内容不支持或超出限制。')) : finish(message.result))
    worker.once('error', () => finish(undefined, new Error('材料处理工作进程失败；检查点已保留。')))
    worker.once('exit', () => { if (!settled) finish(undefined, new Error('材料处理工作进程已退出；检查点已保留。')) })
    if (signal.aborted) abort()
  })
}
