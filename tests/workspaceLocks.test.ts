import { expect, it, vi } from "vitest"
import fs from "node:fs"
import path from "node:path"
import { ensure } from "../src/main/files"
import { acquire } from "../src/main/resources"
import { pathKey, reserve, withWorkspace } from "../src/main/workspaceLocks"
import type { Project, Target } from "../src/shared/types"

function cases() {
  const dir = ensure(path.resolve(process.env.AMBAI_TEST_DIR || "out/test/workspaceLocks"))
  const base = fs.mkdtempSync(path.join(dir, "case-"))
  const project = (name: string, files: string[] = [], output = "out"): Project => {
    const root = ensure(path.join(base, name))
    return {
      title: name,
      uid: name,
      token: name,
      entry: root,
      file: ".",
      root,
      files,
      active: "one",
      issues: [],
      targets: [{ id: "one", binaryDir: output, listingDir: "listing" } as Target]
    }
  }
  return { base, project }
}

function wait() {
  const controller = new AbortController()
  return { controller, signal: controller.signal, waiting: vi.fn<(label: string) => void>() }
}

function gate() {
  let open!: () => void
  const promise = new Promise<void>((resolve) => {
    open = resolve
  })
  return { open, promise }
}

it("keeps manual conflicts explicit and runs Agent requests in order without blocking unrelated work", async () => {
  const { project } = cases()
  const a = project("工程一")
  const b = project("工程二")
  const release = await reserve(a)
  const entered = gate()
  const finish = gate()
  const order: string[] = []
  const first = wait()
  const next = wait()
  const task = withWorkspace(
    a,
    async () => {
      order.push("first")
      entered.open()
      await finish.promise
      return 17
    },
    first
  )
  const second = withWorkspace(
    a,
    async () => {
      order.push("second")
    },
    next
  )
  try {
    await expect(reserve(a)).rejects.toThrow(/工程一 正在使用/)
    await expect(withWorkspace(a, async () => {})).rejects.toThrow(/工程一 正在使用/)
    expect(first.waiting).toHaveBeenCalledExactlyOnceWith(a.title)
    expect(next.waiting).toHaveBeenCalledExactlyOnceWith(a.title)
    await withWorkspace(
      b,
      async () => {
        order.push("parallel")
      },
      wait()
    )
    expect(order).toEqual(["parallel"])
    await Promise.all([release(), release()])
    await entered.promise
    await release()
    expect(order).toEqual(["parallel", "first"])
  } finally {
    finish.open()
    await release()
  }
  expect(await task).toBe(17)
  await second
  expect(order).toEqual(["parallel", "first", "second"])
})

it("prevents overtaking across shared files and build directories even while another resource is held", async () => {
  const { project } = cases()
  const a = project("A", ["../shared/header.h"])
  const b = project("B", ["../shared/header.h"], "../shared/firmware")
  const c = project("C", [], "../shared/other/../firmware")
  const release = await reserve(a)
  const order: string[] = []
  const bWait = wait()
  const cWait = wait()
  const second = withWorkspace(
    b,
    async () => {
      order.push("B")
    },
    bWait
  )
  const third = withWorkspace(
    c,
    async () => {
      order.push("C")
    },
    cWait
  )
  try {
    expect(bWait.waiting).toHaveBeenCalledWith("A")
    expect(cWait.waiting).toHaveBeenCalledWith("B")
    await expect(reserve(c)).rejects.toThrow(/B 正在使用/)
    expect(order).toEqual([])
  } finally {
    await release()
  }
  await Promise.all([second, third])
  expect(order).toEqual(["B", "C"])
})

it("aborting a waiter frees its place immediately while leaving the current owner alone", async () => {
  const { project } = cases()
  const a = project("A", ["../shared/header.h"])
  const b = project("B", ["../shared/header.h"], "../out")
  const c = project("C", [], "../out")
  const release = await reserve(a)
  const wa = wait()
  const wb = wait()
  const run = vi.fn(async () => {})
  try {
    const pending = withWorkspace(b, run, wa)
    const later = withWorkspace(c, async () => "C", wb)
    expect(wb.waiting).toHaveBeenCalledWith("B")
    wa.controller.abort(Error("停止排队"))
    await expect(pending).rejects.toThrow("停止排队")
    expect(await later).toBe("C")
    await expect(reserve(a)).rejects.toThrow(/正在使用/)
    await expect(withWorkspace(b, run, wa)).rejects.toThrow("停止排队")
    const immediate = wait()
    immediate.waiting.mockImplementation(() => immediate.controller.abort())
    await expect(withWorkspace(b, run, immediate)).rejects.toMatchObject({ name: "AbortError" })
  } finally {
    await release()
  }
  await withWorkspace(b, async () => {})
  expect(run).not.toHaveBeenCalled()
})

it("waits for all independent earlier owners, then releases on failure", async () => {
  const { project } = cases()
  const a = project("A", ["../shared/a.h"])
  const b = project("B", ["../shared/b.h"])
  const both = project("C", ["../shared/a.h", "../shared/b.h"])
  const releaseA = await reserve(a)
  const releaseB = await reserve(b)
  const order: string[] = []
  const task = withWorkspace(
    both,
    async () => {
      order.push("failing")
      throw Error("模拟操作失败")
    },
    wait()
  )
  const failed = expect(task).rejects.toThrow("模拟操作失败")
  const next = withWorkspace(
    b,
    async () => {
      order.push("done")
    },
    wait()
  )
  try {
    await releaseA()
    await withWorkspace(project("D"), async () => {})
    expect(order).toEqual([])
  } finally {
    await Promise.all([releaseA(), releaseB()])
  }
  await Promise.all([failed, next])
  expect(order).toEqual(["failing", "done"])
})

it("keeps the independent-process pipe guard and clears the local claim after acquisition failure", async () => {
  const { project } = cases()
  const p = project("外部占用")
  const external = await acquire("Workspace " + pathKey(p.root), p)
  const opts = wait()
  const run = vi.fn(async () => {})
  try {
    await expect(withWorkspace(p, run, opts)).rejects.toThrow(/资源正被占用/)
    expect(opts.waiting).not.toHaveBeenCalled()
    expect(run).not.toHaveBeenCalled()
  } finally {
    await external()
  }
  await withWorkspace(p, run)
  expect(run).toHaveBeenCalledOnce()
})

it("resolves aliases of existing parents even for not-yet-created output directories", async () => {
  const { base, project } = cases()
  const shared = ensure(path.join(base, "shared"))
  fs.symlinkSync(shared, path.join(base, "alias"), process.platform === "win32" ? "junction" : "dir")
  const owner = project("one", [], "../shared/nested/build")
  const peer = project("two", [], "../alias/nested/build")
  const release = await reserve(owner)
  try {
    await expect(reserve(peer)).rejects.toThrow(/正在使用/)
  } finally {
    await release()
  }
})

it("limits physical path lookups to directories for the maximum project file count", async () => {
  const { project } = cases()
  const p = project(
    "large",
    Array.from({ length: 35000 }, (_, i) => "src/part_" + i + ".c")
  )
  ensure(path.join(p.root, "src"))
  const lookup = vi.spyOn(fs.realpathSync, "native")
  try {
    await withWorkspace(p, async () => {})
    expect(lookup.mock.calls.length).toBeLessThan(30)
  } finally {
    lookup.mockRestore()
  }
})
