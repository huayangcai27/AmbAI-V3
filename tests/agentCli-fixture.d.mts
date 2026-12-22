export declare function buildFakeCli(dir: string): string
export declare function writeFakeReply(
  exe: string, n: number, response: unknown, options?: { delay?: number; error?: string }
): void
export declare function fakeRequest(exe: string, n: number):
  | { input: string; args: string[]; cwd: string; schema: string | null; inheritedThread: boolean }
  | undefined
