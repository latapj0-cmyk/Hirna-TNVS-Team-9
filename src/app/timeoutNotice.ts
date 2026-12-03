const KEY = 'hirna.timeoutNotice'

export const flagTimeoutNotice = (): void => sessionStorage.setItem(KEY, '1')
export const hasTimeoutNotice = (): boolean => sessionStorage.getItem(KEY) === '1'
export const clearTimeoutNotice = (): void => sessionStorage.removeItem(KEY)
