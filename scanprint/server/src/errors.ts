/** An error the browser may see. The web app turns the code into words (web/src/strings.ts). */
export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
  ) {
    super(code)
  }
}
export const notFound = () => new ApiError(404, 'not_found')
