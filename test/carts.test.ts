import { createHash } from 'node:crypto'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from '@rstest/core'

let tempLib: string
let tempSrc: string
let carts: typeof import('../src/carts.js')

beforeAll(async () => {
  tempLib = await mkdtemp(join(tmpdir(), 'tic80-lib-test-'))
  tempSrc = await mkdtemp(join(tmpdir(), 'tic80-src-test-'))
  process.env.TIC80_LIBRARY = tempLib
  carts = await import('../src/carts.js')
})

afterAll(async () => {
  await rm(tempLib, { recursive: true, force: true })
  await rm(tempSrc, { recursive: true, force: true })
})

describe('carts library management', () => {
  it('adds, lists, resolves, and removes .tic cartridges', async () => {
    const badFile = join(tempSrc, 'notes.txt')
    await writeFile(badFile, 'hello')
    await expect(carts.addCart(badFile)).rejects.toThrow('Expected a .tic file')

    const cartPath = join(tempSrc, 'demo.tic')
    const data = Buffer.from('demo-cart-bytes-1')
    const expectedHash = createHash('md5').update(data).digest('hex')
    await writeFile(cartPath, data)

    const added = await carts.addCart(cartPath)
    expect(added.id).toBe(expectedHash)
    expect(added.path).toBe(join(tempLib, `${expectedHash}--demo.tic`))

    // Ignore non-cart files inside libraryDir
    await writeFile(join(tempLib, 'stray.txt'), 'ignore me')

    const list = await carts.listCarts()
    expect(list).toHaveLength(1)
    expect(list[0]).toEqual({
      id: expectedHash,
      name: 'demo.tic',
      path: added.path,
    })

    // Resolve by direct file path and by short library ID prefix
    expect(await carts.resolveCart(cartPath)).toBe(cartPath)
    expect(await carts.resolveCart(expectedHash.slice(0, 8))).toBe(added.path)
    await expect(carts.resolveCart('zzzzzzzz')).rejects.toThrow(
      'Supply a file path or unique library ID',
    )

    // Remove rejects invalid ID format and unknown IDs
    await expect(carts.removeCart('not-hex!')).rejects.toThrow(
      'Expected a library ID',
    )
    await expect(carts.removeCart('deadbeef')).rejects.toThrow(
      'Expected one matching library ID',
    )

    const removed = await carts.removeCart(expectedHash.slice(0, 8))
    expect(removed).toHaveLength(1)
    expect(await carts.listCarts()).toHaveLength(0)
  })

  it('validates catalog entries and serves valid cached downloads offline', async () => {
    await expect(
      carts.download({
        id: 1,
        name: 'Bad Hash',
        filename: 'game.tic',
        hash: 'not-md5',
      }),
    ).rejects.toThrow('Invalid catalog entry')

    await expect(
      carts.download({
        id: 2,
        name: 'Traversal',
        filename: '../evil.tic',
        hash: '0123456789abcdef0123456789abcdef',
      }),
    ).rejects.toThrow('Invalid catalog entry')

    const bytes = Buffer.from('cached-cart-payload')
    const hash = createHash('md5').update(bytes).digest('hex')
    const cachedPath = join(tempLib, `${hash}--cached.tic`)
    await writeFile(cachedPath, bytes)

    // Should hit local hash-verified cache without making any network request
    const resolved = await carts.download({
      id: 3,
      name: 'Cached',
      filename: 'cached.tic',
      hash,
    })
    expect(resolved).toBe(cachedPath)
  })

  it('returns undefined from fetchCover for invalid hashes', async () => {
    expect(await carts.fetchCover('invalid-hash')).toBeUndefined()
  })
})
