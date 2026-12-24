"""Authentication routes."""

from __future__ import annotations

import logging
from urllib.parse import parse_qs

from fastapi import (
    APIRouter,
    HTTPException,
    Request,
    Response,
)
from fastapi.responses import HTMLResponse, JSONResponse

from chavanni.core.db.connect import write_tx
from chavanni.core.install_kind import install_kind
from chavanni.web.auth import (
    begin_authentication,
    begin_registration,
    check_origin,
    clear_session_cookie,
    complete_authentication,
    complete_registration,
    create_session,
    current_session,
    has_exact_rp_passkeys,
    has_legacy_null_passkeys,
    passkeys_for_rp,
    redeem_start_signin_code,
    set_session_cookie,
    verify_recovery_key,
    webauthn_status,
)
from chavanni.web.rate_limit import AuthRateLimits, auth_limits, client_address, reserve_attempt
from chavanni.web.routes.common import (
    RealDbDep,
    get_real_config,
)
from chavanni.web.runtime_state import instance_id_hash
from chavanni.web.schemas import (
    AuthStatusResponse,
    LoginVerifyRequest,
    RecoveryLoginRequest,
    RegisterOptionsRequest,
    RegisterVerifyRequest,
)

log = logging.getLogger(__name__)


router = APIRouter()


@router.get("/api/auth/status", response_model=AuthStatusResponse, tags=["auth"])
def auth_status(request: Request, response: Response, conn: RealDbDep) -> AuthStatusResponse:
    cfg = get_real_config(request)
    controller = request.app.state.data_mode
    launch_mode = getattr(request.app.state, "launch_mode", "web")
    sess = current_session(
        request, conn, cfg, touch=controller.current_mode() != "sample"
    )
    rp_id, webauthn_error = webauthn_status(request, cfg)
    cnt = len(passkeys_for_rp(conn, rp_id, launch_mode=launch_mode))
    has_legacy = (
        launch_mode == "web"
        and rp_id is not None
        and not has_exact_rp_passkeys(conn, rp_id)
        and has_legacy_null_passkeys(conn)
    )
    instance_id = getattr(request.app.state, "instance_id", None)
    if launch_mode == "start" and instance_id:
        response.headers["X-Chavanni-Instance-Hash"] = instance_id_hash(instance_id)
    return AuthStatusResponse(
        authenticated=sess is not None,
        scope=sess.scope if sess else None,
        data_mode=controller.current_mode(),
        has_passkeys=cnt > 0,
        rp_id=rp_id,
        passkey_count=cnt,
        webauthn_error=webauthn_error,
        launch_mode=launch_mode,
        is_desktop_app=install_kind() == "app",
        has_legacy_passkeys=has_legacy,
    )


@router.post("/api/auth/start-signin", tags=["auth"])
async def auth_start_signin(request: Request, conn: RealDbDep) -> Response:
    if getattr(request.app.state, "launch_mode", "web") != "start":
        raise HTTPException(status_code=404, detail="Not Found")
    cfg = get_real_config(request)
    content_type = (request.headers.get("content-type") or "").split(";", 1)[0].strip().lower()
    is_json = content_type == "application/json"
    is_form = content_type == "application/x-www-form-urlencoded"
    if not is_json and not is_form:
        raise HTTPException(
            status_code=415,
            detail="Expected application/x-www-form-urlencoded or application/json.",
        )

    allowed_origins: set[str] = set(cfg.allowed_origins)
    expected_host = getattr(request.app.state, "expected_host", None)
    if expected_host:
        allowed_origins.add(f"http://{expected_host}")
    else:
        host = (request.headers.get("host") or "").strip()
        if host:
            allowed_origins.add(f"http://{host}")

    origin = request.headers.get("origin")
    if is_json:
        if origin is None or origin not in allowed_origins:
            raise HTTPException(status_code=403, detail="Origin is not allowed.")
    else:
        if origin is not None and origin != "null" and origin not in allowed_origins:
            raise HTTPException(status_code=403, detail="Origin is not allowed.")

    code = ""
    if is_json:
        try:
            payload = await request.json()
        except Exception as exc:  # noqa: BLE001
            raise HTTPException(status_code=400, detail="Invalid JSON body.") from exc
        if isinstance(payload, dict) and isinstance(payload.get("code"), str):
            code = payload["code"]
    else:
        raw_body = (await request.body()).decode("utf-8", errors="replace")
        values = parse_qs(raw_body, keep_blank_values=True).get("code")
        if values:
            code = values[0]

    instance_id = getattr(request.app.state, "instance_id", None) or ""
    sess = redeem_start_signin_code(
        conn,
        code,
        instance_id=instance_id,
        user_agent=request.headers.get("user-agent"),
        locks_dir=cfg.locks_dir,
    )
    if sess is not None:
        if is_json:
            resp: Response = JSONResponse({"authenticated": True})
        else:
            resp = HTMLResponse(
                content=(
                    "<!doctype html>"
                    '<html lang="en"><head><meta charset="utf-8">'
                    '<meta http-equiv="refresh" content="0;url=/">'
                    "<title>Signing in to Chavanni</title></head>"
                    '<body><p>Signed in. <a href="/">Continue to Chavanni</a></p></body></html>'
                ),
                status_code=200,
            )
        set_session_cookie(resp, cfg, sess)
        return resp

    reserve_attempt(request, AuthRateLimits.START_SIGNIN)
    if is_json:
        raise HTTPException(status_code=403, detail="Sign-in code is invalid or expired.")
    reopen = (
        "Open the Chavanni app again"
        if install_kind() == "app"
        else "Run <code>chavanni start</code> again"
    )
    return HTMLResponse(
        content=(
            "<!doctype html>"
            '<html lang="en"><head><meta charset="utf-8">'
            "<title>Sign-in link expired</title></head>"
            "<body><h1>Sign-in link expired</h1>"
            "<p>This sign-in link is invalid or has expired. "
            f"{reopen} to open a fresh sign-in link.</p>"
            '<p><a href="/">Go to Chavanni</a></p></body></html>'
        ),
        status_code=403,
    )


@router.post("/api/auth/register/options", tags=["auth"])
def auth_register_options(
    body: RegisterOptionsRequest, request: Request, conn: RealDbDep
) -> dict:
    cfg = get_real_config(request)
    check_origin(request, cfg)
    launch_mode = getattr(request.app.state, "launch_mode", "web")
    return begin_registration(
        request,
        conn,
        cfg,
        bootstrap_token=body.bootstrap_token,
        label=body.label,
        launch_mode=launch_mode,
    )


@router.post("/api/auth/register/verify", tags=["auth"])
def auth_register_verify(
    body: RegisterVerifyRequest, request: Request, response: Response, conn: RealDbDep
) -> dict:
    cfg = get_real_config(request)
    check_origin(request, cfg)
    launch_mode = getattr(request.app.state, "launch_mode", "web")
    return complete_registration(
        request,
        response,
        conn,
        cfg,
        challenge_id=body.challenge_id,
        credential=body.credential,
        bootstrap_token=body.bootstrap_token,
        label=body.label,
        launch_mode=launch_mode,
    )


@router.post("/api/auth/login/options", tags=["auth"])
def auth_login_options(request: Request, conn: RealDbDep) -> dict:
    cfg = get_real_config(request)
    check_origin(request, cfg)
    launch_mode = getattr(request.app.state, "launch_mode", "web")
    return begin_authentication(request, conn, cfg, launch_mode=launch_mode)


@router.post("/api/auth/login/verify", tags=["auth"])
def auth_login_verify(
    body: LoginVerifyRequest, request: Request, response: Response, conn: RealDbDep
) -> dict:
    cfg = get_real_config(request)
    check_origin(request, cfg)
    launch_mode = getattr(request.app.state, "launch_mode", "web")
    return complete_authentication(
        request,
        response,
        conn,
        cfg,
        challenge_id=body.challenge_id,
        credential=body.credential,
        launch_mode=launch_mode,
    )


@router.post("/api/auth/recovery/login", tags=["auth"])
def auth_recovery_login(
    body: RecoveryLoginRequest, request: Request, response: Response, conn: RealDbDep
) -> dict:
    cfg = get_real_config(request)
    check_origin(request, cfg)
    # A recovery session must register a replacement passkey, which an IP host can't do.
    _, webauthn_error = webauthn_status(request, cfg)
    if webauthn_error is not None:
        raise HTTPException(status_code=400, detail=webauthn_error)
    # Count the attempt before the slow scrypt check, so parallel guesses cannot all pass the
    # limit while the first one is being verified.
    reserve_attempt(request, AuthRateLimits.RECOVERY)
    if not verify_recovery_key(conn, body.recovery_key):
        raise HTTPException(status_code=401, detail="Invalid recovery key.")
    auth_limits(request).succeeded(AuthRateLimits.RECOVERY, client_address(request))
    sess = create_session(
        conn, scope="passkey_recovery_only", user_agent=request.headers.get("user-agent")
    )
    set_session_cookie(response, cfg, sess)
    return {
        "authenticated": True,
        "scope": "passkey_recovery_only",
        "message": "Recovery key accepted. Register a new passkey now.",
    }


@router.post("/api/auth/logout", tags=["auth"])
def auth_logout(request: Request, response: Response, conn: RealDbDep) -> dict:
    cfg = get_real_config(request)
    check_origin(request, cfg)
    sess = current_session(request, conn, cfg)
    if sess is not None:
        with write_tx(conn):
            conn.execute("DELETE FROM sessions WHERE id = ?", (sess.row_id,))
    clear_session_cookie(response, cfg)
    return {"authenticated": False}
