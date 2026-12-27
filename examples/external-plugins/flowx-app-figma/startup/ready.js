// 只提供安装事件，供 Chrome 初始化无窗口标签。无需访问网页或保存数据。
chrome.runtime.onInstalled.addListener(() => {})
