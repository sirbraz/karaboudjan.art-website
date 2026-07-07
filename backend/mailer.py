"""
mailer.py — thin async wrapper around Resend for transactional email.

Silently no-ops when RESEND_API_KEY is missing so local dev doesn't break.
All emails use inline CSS + tables per Resend/HTML email best practices.
"""
from __future__ import annotations
import os
import asyncio
import logging
from typing import Optional

logger = logging.getLogger(__name__)

_RESEND_API_KEY = os.environ.get("RESEND_API_KEY")
_SENDER = os.environ.get("RESEND_FROM_EMAIL") or "no-reply@karaboudjan.art"
_ENABLED = bool(_RESEND_API_KEY)

if _ENABLED:
    try:
        import resend  # type: ignore
        resend.api_key = _RESEND_API_KEY
    except Exception as e:  # noqa: BLE001
        logger.warning("Resend SDK failed to init: %s", e)
        _ENABLED = False


async def send_email(to: str, subject: str, html: str, reply_to: Optional[str] = None) -> Optional[str]:
    """Send a single transactional email. Returns the message id, or None on
    failure / when Resend is not configured."""
    if not _ENABLED or not to:
        logger.info("Email suppressed (enabled=%s to=%s)", _ENABLED, to)
        return None
    import resend  # type: ignore
    params = {
        "from": _SENDER,
        "to": [to],
        "subject": subject,
        "html": html,
    }
    if reply_to:
        params["reply_to"] = reply_to
    try:
        res = await asyncio.to_thread(resend.Emails.send, params)
        msg_id = (res or {}).get("id") if isinstance(res, dict) else None
        logger.info("Resend accepted email id=%s to=%s", msg_id, to)
        return msg_id
    except Exception as e:  # noqa: BLE001
        logger.exception("Resend send failed: %s", e)
        return None


# ---------------------------------------------------------------------------
# Templates
# ---------------------------------------------------------------------------
def account_deleted_template(username: str, restore_url: str, export_url: str, grace_days: int = 7) -> tuple[str, str]:
    """Returns (subject, html)."""
    subject = "Sua conta na Karaboudjan.art foi deletada"
    html = f"""
<!DOCTYPE html><html><body style="margin:0;padding:0;background:#F3F4F6;font-family:Georgia,serif;color:#24252A">
<table role="presentation" cellpadding="0" cellspacing="0" border="0" width="100%" style="padding:32px 12px">
  <tr><td align="center">
    <table role="presentation" cellpadding="0" cellspacing="0" border="0" width="560" style="background:#fff;border-radius:14px;overflow:hidden;box-shadow:0 20px 40px -20px rgba(0,0,0,0.15)">
      <tr><td style="padding:26px 30px 8px">
        <h1 style="margin:0 0 6px;font-family:Georgia,serif;font-size:22px;color:#24252A">Até breve, @{username}.</h1>
        <p style="margin:0;color:#4B5563;font-size:14px;line-height:1.6">
          A gente sente muito que você esteja partindo. Cada estante aqui perde um pouco de luz sem sua curadoria — obrigado por ter caminhado com a gente até aqui.
        </p>
      </td></tr>
      <tr><td style="padding:0 30px 8px">
        <p style="margin:16px 0 4px;color:#24252A;font-size:14px;line-height:1.6">
          Sua conta acabou de entrar em processo de exclusão. Você tem
          <strong>{grace_days} dias corridos</strong> pra reverter caso mude de ideia (ou caso não tenha sido você).
        </p>
      </td></tr>
      <tr><td align="center" style="padding:14px 30px 4px">
        <table role="presentation" cellpadding="0" cellspacing="0" border="0"><tr><td align="center" bgcolor="#B91C1C" style="border-radius:999px">
          <a href="{restore_url}" style="display:inline-block;padding:12px 26px;color:#fff;font-family:Arial,sans-serif;font-size:14px;font-weight:700;text-decoration:none">Não fui eu — recuperar conta</a>
        </td></tr></table>
      </td></tr>
      <tr><td style="padding:20px 30px 4px">
        <h2 style="margin:0 0 6px;font-family:Georgia,serif;font-size:16px;color:#24252A">Antes de sumir de vez: baixe seus dados</h2>
        <p style="margin:0;color:#4B5563;font-size:13.5px;line-height:1.6">
          Pela LGPD você tem direito a uma cópia de tudo que criou aqui (posts, comentários, favoritos, coleções e capas).
          Clique no botão abaixo para abrir a página de solicitação — só ali durante esse ciclo de exclusão você poderá gerar o arquivo.
        </p>
      </td></tr>
      <tr><td align="center" style="padding:8px 30px 22px">
        <table role="presentation" cellpadding="0" cellspacing="0" border="0"><tr><td align="center" bgcolor="#0088A9" style="border-radius:999px">
          <a href="{export_url}" style="display:inline-block;padding:11px 26px;color:#fff;font-family:Arial,sans-serif;font-size:13.5px;font-weight:700;text-decoration:none">Solicitar meus dados (LGPD)</a>
        </td></tr></table>
      </td></tr>
      <tr><td style="padding:0 30px 24px">
        <p style="margin:0;color:#6B7280;font-size:12.5px;line-height:1.6">
          Se os botões não abrirem, copie e cole:<br/>
          Recuperar: <span style="word-break:break-all;color:#0088A9">{restore_url}</span><br/>
          Baixar dados: <span style="word-break:break-all;color:#0088A9">{export_url}</span>
        </p>
      </td></tr>
      <tr><td bgcolor="#F9FAFB" style="padding:16px 30px;border-top:1px solid #E5E7EB">
        <p style="margin:0;color:#9CA3AF;font-size:11.5px;line-height:1.5">
          Este email foi disparado automaticamente. Não é preciso responder.<br/>
          Karaboudjan.art — o cantinho tranquilo dos leitores que preferem calma a algoritmo.
        </p>
      </td></tr>
    </table>
  </td></tr>
</table>
</body></html>"""
    return subject, html


def data_export_ready_template(username: str, download_url: str, expires_hours: int = 48) -> tuple[str, str]:
    subject = "Seus dados na Karaboudjan.art estão prontos para download"
    html = f"""
<!DOCTYPE html><html><body style="margin:0;padding:0;background:#F3F4F6;font-family:Georgia,serif;color:#24252A">
<table role="presentation" cellpadding="0" cellspacing="0" border="0" width="100%" style="padding:32px 12px">
  <tr><td align="center">
    <table role="presentation" cellpadding="0" cellspacing="0" border="0" width="560" style="background:#fff;border-radius:14px;overflow:hidden;box-shadow:0 20px 40px -20px rgba(0,0,0,0.15)">
      <tr><td style="padding:26px 30px 8px">
        <h1 style="margin:0 0 6px;font-family:Georgia,serif;font-size:22px;color:#24252A">Seus dados, @{username}, prontinhos.</h1>
        <p style="margin:0;color:#4B5563;font-size:14px;line-height:1.6">
          Preparamos um arquivo .zip com tudo o que é seu na Karaboudjan.art: publicações, comentários, favoritos, coleções e capas.
          É o seu direito à portabilidade (LGPD) e o mínimo que a gente pode fazer.
        </p>
      </td></tr>
      <tr><td align="center" style="padding:22px 30px">
        <table role="presentation" cellpadding="0" cellspacing="0" border="0"><tr><td align="center" bgcolor="#0088A9" style="border-radius:999px">
          <a href="{download_url}" style="display:inline-block;padding:12px 30px;color:#fff;font-family:Arial,sans-serif;font-size:14px;font-weight:700;text-decoration:none">Baixar meus dados</a>
        </td></tr></table>
      </td></tr>
      <tr><td style="padding:0 30px 26px">
        <p style="margin:0;color:#6B7280;font-size:12.5px;line-height:1.6">
          O link fica ativo por <strong>{expires_hours} horas</strong>. Depois desse prazo, o arquivo é removido dos nossos servidores.<br/>
          Se o botão acima não abrir, copie o link:<br/>
          <span style="word-break:break-all;color:#0088A9">{download_url}</span>
        </p>
      </td></tr>
      <tr><td bgcolor="#F9FAFB" style="padding:16px 30px;border-top:1px solid #E5E7EB">
        <p style="margin:0;color:#9CA3AF;font-size:11.5px;line-height:1.5">
          Karaboudjan.art — o cantinho tranquilo dos leitores que preferem calma a algoritmo.
        </p>
      </td></tr>
    </table>
  </td></tr>
</table>
</body></html>"""
    return subject, html


__all__ = ["send_email", "account_deleted_template", "data_export_ready_template"]
