import { ValidationError } from 'src/error'

/** A missing or empty value passes: required fields are checked by the OpenAPI schema. */
export function assertMinLength(label: string, value: string | undefined, min: number): void {
  if (value && value.length < min) throw new ValidationError(`${label} must be at least ${min} characters long`)
}
