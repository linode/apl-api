import { ValidationError } from 'src/error'
import { assertMinLength } from './assert'

describe('assertMinLength', () => {
  it('rejects a value shorter than the minimum and lets a missing or empty value pass', () => {
    expect(() => assertMinLength('Secret name', 'a', 2)).toThrow(
      new ValidationError('Secret name must be at least 2 characters long'),
    )
    expect(() => assertMinLength('Secret name', 'ab', 2)).not.toThrow()
    expect(() => assertMinLength('Secret name', undefined, 2)).not.toThrow()
    expect(() => assertMinLength('Secret name', '', 2)).not.toThrow()
  })
})
