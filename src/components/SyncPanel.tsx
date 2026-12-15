import { useState, type FormEvent } from "react";
import { useSync, type SyncStatus } from "@/store/syncStore";

const STATUS_TEXT: Record<SyncStatus, string> = {
  off: "연동 꺼짐",
  signedOut: "로그인 전",
  connecting: "연결하는 중…",
  syncing: "저장하는 중…",
  synced: "연동됨",
  error: "연동 안 됨",
};

function timeAgo(t: number | null): string {
  if (!t) return "아직 없음";
  const s = Math.round((Date.now() - t) / 1000);
  if (s < 10) return "방금";
  if (s < 60) return `${s}초 전`;
  if (s < 3600) return `${Math.round(s / 60)}분 전`;
  return new Date(t).toLocaleString();
}

/** "기기 연동" sheet over the device: sign in by email code, then show sync status. */
export function SyncPanel() {
  const s = useSync();
  const [email, setEmail] = useState("");
  const [code, setCode] = useState("");

  const submitEmail = (e: FormEvent) => {
    e.preventDefault();
    if (email.includes("@")) void s.requestCode(email);
  };
  const submitCode = (e: FormEvent) => {
    e.preventDefault();
    if (code.trim().length >= 6) void s.confirmCode(code);
  };

  let body;
  if (s.status === "off") {
    body = (
      <p>
        이 빌드에는 Supabase 설정이 없어서 이 기기에만 저장돼요.
        <br />
        <code>.env.local</code>에 주소와 키를 넣고 다시 빌드해 주세요.
      </p>
    );
  } else if (s.email) {
    body = (
      <>
        <div className="sync-row">
          <span>계정</span>
          <b title={s.email}>{s.email}</b>
        </div>
        <div className="sync-row">
          <span>상태</span>
          <b className={`sync-dot ${s.status}`}>{STATUS_TEXT[s.status]}</b>
        </div>
        <div className="sync-row">
          <span>마지막 저장</span>
          <b>{timeAgo(s.lastSyncedAt)}</b>
        </div>
        <p className="sync-note">같은 이메일로 로그인한 기기끼리 모찌를 함께 키워요. 한 번에 한 기기에서 돌봐 주세요.</p>
        <div className="sync-actions">
          <button type="button" disabled={s.busy} onClick={() => void s.syncNow()}>
            지금 동기화
          </button>
          <button type="button" className="ghost" disabled={s.busy} onClick={() => void s.logout()}>
            로그아웃
          </button>
        </div>
      </>
    );
  } else if (s.codeSentTo) {
    body = (
      <form onSubmit={submitCode}>
        <p>
          <b>{s.codeSentTo}</b>로 보낸 인증 코드를 입력해 주세요.
        </p>
        <input
          autoFocus
          inputMode="numeric"
          autoComplete="one-time-code"
          maxLength={10}
          placeholder="123456"
          value={code}
          onChange={(e) => setCode(e.target.value.replace(/\D/g, ""))}
        />
        <div className="sync-actions">
          <button type="submit" disabled={s.busy || code.length < 6}>
            확인
          </button>
          <button type="button" className="ghost" disabled={s.busy} onClick={s.cancelCode}>
            이메일 다시 입력
          </button>
        </div>
      </form>
    );
  } else {
    body = (
      <form onSubmit={submitEmail}>
        <p>이메일로 로그인하면 다른 기기에서도 같은 모찌를 키울 수 있어요.</p>
        <input
          autoFocus
          type="email"
          autoComplete="email"
          placeholder="you@example.com"
          value={email}
          onChange={(e) => setEmail(e.target.value)}
        />
        <div className="sync-actions">
          <button type="submit" disabled={s.busy || !email.includes("@")}>
            {s.busy ? "보내는 중…" : "인증 코드 받기"}
          </button>
        </div>
      </form>
    );
  }

  return (
    <div className="sync-backdrop" onPointerDown={(e) => e.target === e.currentTarget && s.closePanel()}>
      <div className="sync-card" role="dialog" aria-label="기기 연동">
        <div className="sync-title">
          <span>기기 연동</span>
          <button type="button" className="close" aria-label="닫기" onClick={s.closePanel}>
            ×
          </button>
        </div>
        {body}
        {s.error && <p className="sync-error">{s.error}</p>}
      </div>
    </div>
  );
}
