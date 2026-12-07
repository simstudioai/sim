import { describe, expect, it } from 'vitest'
import { getTransitiveSubBlockDependents } from '@/lib/workflows/subblocks/dependencies'
import { ImageGeneratorV2Block } from '@/blocks/blocks/image_generator'

const REFERENCE_IMAGE_FIELDS = ['referenceImagesUpload', 'referenceImagesInput']

/** The subblocks the editor clears when `changed` is edited. */
function clearedBy(changed: string) {
  return getTransitiveSubBlockDependents(ImageGeneratorV2Block.subBlocks, [changed]).map(
    ({ subBlockId }) => subBlockId
  )
}

describe('Image Generator reference images', () => {
  it.each(['model', 'provider'])('keeps attached reference images when the %s changes', (field) => {
    const cleared = clearedBy(field)
    for (const referenceField of REFERENCE_IMAGE_FIELDS) {
      expect(cleared).not.toContain(referenceField)
    }
  })
})

describe('Image Generator reference images at run time', () => {
  const runParams = (referenceImages: unknown) => {
    const toParams = ImageGeneratorV2Block.tools.config?.params
    if (!toParams) throw new Error('Image Generator has no params mapping')
    return toParams({
      provider: 'openai',
      apiKey: 'test-key',
      prompt: 'a red cube',
      referenceImages,
    })
  }

  it.each([
    ['an empty file list', []],
    ['an empty list as text', '[]'],
  ])(
    'fails when a reference resolves to %s instead of running from the prompt alone',
    (_, value) => {
      expect(() => runParams(value)).toThrow('Reference Images resolved to no files')
    }
  )

  it.each([
    ['unset', undefined],
    ['cleared', null],
    ['blank', ''],
  ])('runs from the prompt alone when the field is %s', (_, value) => {
    expect(runParams(value).referenceImages).toBeUndefined()
  })
})
