import { describe, expect, it } from "vitest"
import { captureLimits, captureName, captureSize, mapCaptureRect } from "../src/shared/capture"

describe("选区截图几何与限制", () => {
  it("按显示器缩放取原生像素，超过附件限制时等比缩小", () => {
    expect(captureSize({ width: 1920, height: 1080 }, 1)).toEqual({ width: 1920, height: 1080 })
    expect(captureSize({ width: 1920, height: 1080 }, 1.5)).toEqual({ width: 2880, height: 1620 })
    expect(captureSize({ width: 1920, height: 1080 }, 2)).toEqual({ width: 3840, height: 2160 })
    // 无效缩放按 1 处理，避免产生 0 像素或 NaN。
    expect(captureSize({ width: 1280, height: 720 }, Number.NaN)).toEqual({ width: 1280, height: 720 })
    expect(captureSize({ width: 1280, height: 720 }, 0)).toEqual({ width: 1280, height: 720 })
    const huge = captureSize({ width: 10000, height: 6000 }, 2)
    expect(Math.max(huge.width, huge.height)).toBeLessThanOrEqual(captureLimits.maxSide)
    expect(huge.width * huge.height).toBeLessThanOrEqual(captureLimits.maxPixels)
    expect(huge.width / huge.height).toBeCloseTo(10000 / 6000, 2)
  })

  it("把 CSS 选区换算为整屏截图像素并限制在画面内", () => {
    const css = { width: 1920, height: 1080 }
    const image = { width: 3840, height: 2160 }
    expect(mapCaptureRect({ x: 100, y: 50, width: 200, height: 100 }, css, image)).toEqual({
      x: 200,
      y: 100,
      width: 400,
      height: 200
    })
    // 选区超出边界时裁到画面范围。
    expect(mapCaptureRect({ x: -20, y: -10, width: 120, height: 60 }, css, image)).toEqual({
      x: 0,
      y: 0,
      width: 200,
      height: 100
    })
    const edge = mapCaptureRect({ x: 1900, y: 1060, width: 100, height: 100 }, css, image)!
    expect(edge.x + edge.width).toBeLessThanOrEqual(image.width)
    expect(edge.y + edge.height).toBeLessThanOrEqual(image.height)
    // 过小、反向或非数值选区不裁剪。
    expect(mapCaptureRect({ x: 10, y: 10, width: 3, height: 80 }, css, image)).toBeNull()
    expect(mapCaptureRect({ x: 10, y: 10, width: 80, height: 3 }, css, image)).toBeNull()
    expect(mapCaptureRect({ x: 100, y: 100, width: -50, height: 40 }, css, image)).toBeNull()
    expect(mapCaptureRect({ x: Number.NaN, y: 0, width: 50, height: 50 }, css, image)).toBeNull()
  })

  it("截图名称带日期时间，可直接作为附件显示名", () => {
    const name = captureName(new Date(2026, 11, 21, 9, 5, 6))
    expect(name).toBe("截图-20261221-090506")
    expect(name).not.toMatch(/[\\/:*?"<>|\x00-\x1f\x7f]/)
    expect(name).not.toMatch(/[. ]$/)
    expect(name.length).toBeLessThanOrEqual(90)
  })
})
