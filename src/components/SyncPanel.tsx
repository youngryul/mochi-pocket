import { useEffect, useState, type FormEvent } from "react";
import { formatCode } from "@/lib/cloud";
import { useSync, type SyncStatus } from "@/store/syncStore";

const STATUS_TEXT: Record<SyncStatus, string> = {
  off: "연동 꺼짐",
  unlinked: "연동 전",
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

/** Re-render every second (for the code countdown and "n초 전"). */
function useClock() {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, []);
  return now;
}

function CodeBox({ text, expiresAt, now }: { text: string; expiresAt: number; now: number }) {
  const left = Math.max(0, Math.round((expiresAt - now) / 1000));
  if (left === 0) return <p className="sync-note">코드가 만료됐어요. 새로 만들어 주세요.</p>;
  return (
    <div className="sync-code">
      <b>{formatCode(text)}</b>
      <small>
        다른 기기에서 입력해 주세요 · {Math.floor(left / 60)}:{String(left % 60).padStart(2, "0")}
      </small>
    </div>
  );
}

/** "기기 연동" sheet over the device: share this pet with a code, or join another device's pet. */
export function SyncPanel() {
  const s = useSync();
  const now = useClock();
  const [entering, setEntering] = useState(false);
  const [input, setInput] = useState("");

  const submitCode = async (e: FormEvent) => {
    e.preventDefault();
    if (input.replace(/[^A-Za-z0-9]/g, "").length < 8) return;
    if (await s.join(input)) {
      setEntering(false);
      setInput("");
    }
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
  } else if (entering) {
    body = (
      <form onSubmit={submitCode}>
        <p>다른 기기에서 만든 연동 코드를 입력해 주세요.</p>
        <input
          autoFocus
          className="code-input"
          autoComplete="off"
          spellCheck={false}
          maxLength={9}
          placeholder="ABCD-EFGH"
          value={input}
          onChange={(e) => setInput(formatCode(e.target.value))}
        />
        <p className="sync-note">이 기기의 모찌 대신 그 기기의 모찌를 함께 키우게 돼요.</p>
        <div className="sync-actions">
          <button type="submit" disabled={s.busy || input.replace(/-/g, "").length < 8}>
            {s.busy ? "연결하는 중…" : "연결"}
          </button>
          <button type="button" className="ghost" disabled={s.busy} onClick={() => setEntering(false)}>
            취소
          </button>
        </div>
      </form>
    );
  } else if (!s.linked) {
    body = (
      <>
        <p>연동 코드로 다른 기기와 모찌를 함께 키울 수 있어요. 로그인은 필요 없어요.</p>
        {s.code && <CodeBox text={s.code.text} expiresAt={s.code.expiresAt} now={now} />}
        <div className="sync-actions">
          <button type="button" disabled={s.busy} onClick={() => void s.makeCode()}>
            {s.busy ? "만드는 중…" : "연동 코드 만들기"}
          </button>
          <button type="button" className="ghost" disabled={s.busy} onClick={() => setEntering(true)}>
            코드 입력하기
          </button>
        </div>
      </>
    );
  } else {
    body = (
      <>
        <div className="sync-row">
          <span>상태</span>
          <b className={`sync-dot ${s.status}`}>{STATUS_TEXT[s.status]}</b>
        </div>
        <div className="sync-row">
          <span>함께하는 기기</span>
          <b>{s.members ? `${s.members}대` : "-"}</b>
        </div>
        <div className="sync-row">
          <span>마지막 저장</span>
          <b>{timeAgo(s.lastSyncedAt)}</b>
        </div>
        {s.code ? (
          <CodeBox text={s.code.text} expiresAt={s.code.expiresAt} now={now} />
        ) : (
          <p className="sync-note">기기를 더 이으려면 연동 코드를 만들어 그 기기에서 입력하세요.</p>
        )}
        <div className="sync-actions">
          <button type="button" disabled={s.busy} onClick={() => void s.makeCode()}>
            연동 코드 만들기
          </button>
          <button type="button" className="ghost" disabled={s.busy} onClick={() => void s.syncNow()}>
            지금 동기화
          </button>
          <button type="button" className="ghost" disabled={s.busy} onClick={() => void s.unlink()}>
            연동 해제
          </button>
        </div>
      </>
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
