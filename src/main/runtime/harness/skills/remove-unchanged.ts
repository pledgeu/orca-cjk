import { randomUUID } from 'node:crypto'
import { constants } from 'node:fs'
import { link, lstat, open, realpath, unlink } from 'node:fs/promises'
import { dirname } from 'node:path'
import { readNodeFileHandleWithinLimit } from '#shared/file-content/node-bounded-file-reader'
import { renameFileWithWindowsRetryAsync } from '#shared/file-write/windows-retry-file-operations'

async function unchanged(held: string, expected: string) {
  const stats = await lstat(held)
  if (!stats.isFile() || stats.nlink !== 1 || dirname(await realpath(held)) !== dirname(held)) {
    return false
  }
  const handle = await open(
    held,
    constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0)
  )
  try {
    const current = await readNodeFileHandleWithinLimit(handle, 256 * 1024, {
      regularFileOnly: true
    })
    return (
      current.stats.dev === stats.dev &&
      current.stats.ino === stats.ino &&
      current.buffer.equals(Buffer.from(expected))
    )
  } finally {
    await handle.close()
  }
}

export async function removeUnchangedSkill(file: string, expected: string) {
  const held = `${file}.${randomUUID()}.held`
  // Verify that this volume can restore a concurrently edited file without overwriting a new save.
  await link(file, held)
  await unlink(held)
  await renameFileWithWindowsRetryAsync(file, held)
  let matches = false
  try {
    matches = await unchanged(held, expected)
  } finally {
    if (!matches) {
      await link(held, file)
    }
    await unlink(held)
  }
  return matches
}
