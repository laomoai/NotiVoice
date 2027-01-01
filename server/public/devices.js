// The deep link is never stored in the DOM or retained between refreshes.
let pairing
export const isConnecting = () => Boolean(pairing)
export function resetConnection() {
  pairing = undefined
}

export function inviteMac({ list, devices, add, action, request, tell }) {
  if (pairing && devices.some((device) => !pairing.known.has(device.id))) {
    resetConnection()
    tell('Mac 已连接。播报声音和免打扰可在 Mac 上设置。')
  }
  const panel = add(list, 'section', '', 'pair')
  add(panel, 'h2', '在 Mac 上听通知')
  add(panel, 'p', '请在已安装 NotiVoice 的 Mac 上打开此页，允许浏览器打开应用。')
  const row = add(panel, 'div', '', 'row')
  const connect = add(row, 'button', '连接 Mac', 'primary')
  const status = add(row, 'small', '')
  status.setAttribute('aria-live', 'polite')
  function update() {
    const expired = pairing && Date.now() >= pairing.until
    if (expired) resetConnection()
    connect.textContent = pairing ? '重新打开应用' : '连接 Mac'
    status.textContent = expired
      ? '连接已过期，请重试。'
      : pairing
        ? '请在 Mac 上确认。若没有弹出提示，请检查应用是否已安装。'
        : '只在自己的设备上操作。连接后可接收并播报通知。'
  }
  update()
  action(connect, async () => {
    const result = await request('connect', {})
    if (!result || !panel.isConnected) return
    let link
    try {
      link = new URL(result.url)
      if (
        link.protocol !== 'notivoice:' ||
        link.host !== 'connect' ||
        link.searchParams.get('origin') !== location.origin ||
        !link.searchParams.get('ticket') ||
        !(result.expires_in > 0)
      ) throw Error()
    } catch {
      throw Error('无法打开 NotiVoice，请检查服务设置。')
    }
    pairing = {
      known: new Set(devices.map((device) => device.id)),
      until: Date.now() + result.expires_in * 1000,
    }
    update()
    try {
      location.assign(link.href)
    } catch {
      resetConnection()
      update()
      throw Error('浏览器未能打开应用，请在 Mac 上安装 NotiVoice 后重试。')
    }
  })
}

export function showDevices(ui) {
  const { list, devices, request, refresh, add, action, tell, confirmAction } = ui
  inviteMac(ui)
  add(list, 'h2', '已连接设备 · ' + devices.length, 'device-title')
  if (!devices.length) add(list, 'p', '暂无已连接的 Mac', 'empty')
  for (const device of devices) {
    const row = add(list, 'article', '')
    const detail = add(row, 'div', '')
    add(detail, 'b', device.name)
    add(detail, 'p', '本机编号 ' + device.id.slice(0, 8) + ' · 连接于 ' + new Date(device.created_at).toLocaleString('zh-CN'))
    action(add(row, 'button', '撤销授权'), async (event) => {
      if (!(await confirmAction('撤销后，这台 Mac 将停止同步，已下载的通知仍保留在本机。', '确认撤销', event.currentTarget))) return
      if (await request('revoke', { id: device.id })) {
        await refresh('devices')
        tell('已撤销授权')
      }
    })
  }
}
