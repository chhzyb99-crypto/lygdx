const crypto = require('node:crypto');

// 短信验证码模块：当前为 mock 模式，控制台输出验证码；
// 将来接入真实短信服务（如腾讯云SMS）时，只需实现 realSend 即可。
const SMS_MODE = process.env.SMS_MODE || 'mock';

function genCode() {
  return String(crypto.randomInt(100000, 999999));
}

async function send(phone, code) {
  if (SMS_MODE === 'mock') {
    console.log(`[SMS-MOCK] 发送验证码 -> ${phone}: ${code}`);
    return { mock: true, code };
  }
  // TODO: 在此接入真实短信服务商 SDK（腾讯云/阿里云SMS）
  // await realSend(phone, code);
  return { mock: false };
}

module.exports = { genCode, send, SMS_MODE };
