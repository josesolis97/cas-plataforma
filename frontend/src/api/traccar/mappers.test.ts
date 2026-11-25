import { describe, expect, it } from 'vitest'
import { toUser, type TraccarUser } from './mappers'

const user = (attributes?: Record<string, unknown>): TraccarUser => ({
  id: 1,
  name: 'Ana',
  email: 'ana@example.com',
  administrator: false,
  readonly: false,
  attributes,
})

describe('toUser casTrips', () => {
  it.each([
    ['boolean true', true],
    ['the string "true"', 'true'],
    ['a padded, upper-case "TRUE"', ' TRUE '],
  ])('enables the trips feature for %s', (_, value) => {
    expect(toUser(user({ casTrips: value })).casTrips).toBe(true)
  })

  it.each([
    ['the string "1"', '1'],
    ['boolean false', false],
    ['the string "0"', '0'],
    ['an empty string', ''],
    ['the number 1', 1],
    ['null', null],
  ])('does not enable it for %s', (_, value) => {
    expect(toUser(user({ casTrips: value })).casTrips).toBe(false)
  })

  it('does not enable it when the attribute is absent or there are no attributes', () => {
    expect(toUser(user({})).casTrips).toBe(false)
    expect(toUser(user()).casTrips).toBe(false)
  })

  it('does not let administrators bypass the flag', () => {
    expect(toUser({ ...user({}), administrator: true }).casTrips).toBe(false)
  })
})
