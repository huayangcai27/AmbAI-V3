import type { StorybookConfig } from "@storybook/react-vite"
import tailwind from "@tailwindcss/vite"
const config: StorybookConfig = {
  framework: "@storybook/react-vite",
  stories: ["../src/ui/components/*.stories.tsx"],
  core: { disableTelemetry: true },
  async viteFinal(vite) {
    vite.plugins = [...(vite.plugins || []), tailwind()]
    return vite
  }
}
export default config
