import { tr } from "../language"
import type { Check } from "../../shared/types"
export function CheckTable({ rows }: { rows: Check[] }) {
  const timed = rows.some((row) => row.elapsedMs !== undefined)
  return (
    <table>
      <thead>
        <tr>
          <th>{tr("用例", "Test case")}</th>
          <th>{tr("输入", "Input")}</th>
          <th>{tr("预期", "Expected")}</th>
          <th>{tr("实际", "Actual")}</th>
          {timed && <th>{tr("耗时 (ms)", "Time (ms)")}</th>}
          <th>{tr("结果", "Result")}</th>
        </tr>
      </thead>
      <tbody>
        {rows.map((c, i) => (
          <tr key={i}>
            <td>{c.name}</td>
            <td>{c.input}</td>
            <td>{c.expected}</td>
            <td>{c.actual}</td>
            {timed && <td>{c.elapsedMs ?? "—"}</td>}
            <td className={c.ok ? "good" : "bad"}>{c.ok ? tr("通过", "Pass") : tr("失败", "Fail")}</td>
          </tr>
        ))}
      </tbody>
    </table>
  )
}
