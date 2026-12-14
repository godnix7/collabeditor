// Password reset mail. Without SMTP_URL the link is printed to the server console.
import nodemailer from 'nodemailer'

export async function sendResetLink (to, pathAndQuery) {
  const link = `${process.env.APP_URL || `http://localhost:${process.env.PORT || 3000}`}${pathAndQuery}`
  if (!process.env.SMTP_URL) {
    console.log(`\nPassword reset for ${to}:\n${link}\n(set SMTP_URL to send this by email)\n`)
    return
  }
  await nodemailer.createTransport(process.env.SMTP_URL).sendMail({
    from: process.env.MAIL_FROM || 'CodeRoom <no-reply@coderoom.local>',
    to,
    subject: 'Reset your CodeRoom password',
    text: `Open this link within one hour to set a new password:\n\n${link}\n\nIf you did not ask for this, ignore this message.`,
  })
}
