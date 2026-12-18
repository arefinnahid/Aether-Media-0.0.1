import React from "react";
import { Trash2, AlertCircle } from "../icons";

export interface PlayerAlertModalsProps {
  deleteConfirm: { dlId: string; filePath?: string } | null;
  onCloseDeleteConfirm: () => void;
  onConfirmDelete: (target: { dlId: string; filePath?: string }) => void;

  deadStreamNotify: { streamName: string; entryId: string; hasNext: boolean } | null;
  onCloseDeadStream: () => void;
  onSkipDeadStreamNext: () => void;

  scrapeFailedNotify: { url: string; reason: string } | null;
  onCloseScrapeFailed: () => void;
  onRetryScrapeFailed: (url: string) => void;

  ytdlpRateLimitNotify: boolean;
  onCloseRateLimit: () => void;

  restrictedMediaNotify?: { title?: string; message: string; url?: string } | null;
  onCloseRestrictedMedia?: () => void;
}

export const PlayerAlertModals: React.FC<PlayerAlertModalsProps> = ({
  deleteConfirm,
  onCloseDeleteConfirm,
  onConfirmDelete,
  deadStreamNotify,
  onCloseDeadStream,
  onSkipDeadStreamNext,
  scrapeFailedNotify,
  onCloseScrapeFailed,
  onRetryScrapeFailed,
  ytdlpRateLimitNotify,
  onCloseRateLimit,
  restrictedMediaNotify,
  onCloseRestrictedMedia,
}) => {
  return (
    <>
      {/* ── Delete Confirm Modal ── */}
      <div
        className={`fixed inset-0 z-[1000] flex items-center justify-center ${deleteConfirm ? "pointer-events-auto" : "pointer-events-none"}`}
      >
        <div
          className={`absolute inset-0 transition-all duration-300 ease-out ${deleteConfirm
            ? "bg-black/60 opacity-100"
            : "bg-transparent opacity-0 pointer-events-none"}`}
          onClick={onCloseDeleteConfirm}
        ></div>

        <div
          className={`glass-panel relative z-10 mx-4 w-full max-w-[480px] shadow-2xl shadow-black/50 transition-all duration-300 ease-out ${deleteConfirm ? "scale-100 opacity-100" : "scale-95 opacity-0"} flex flex-col p-8`}
        >
          <div className="flex items-center justify-center gap-2.5 mb-4">
            <Trash2 className="w-5 h-5 text-white" />
            <h3 className="text-lg font-medium text-white tracking-wide m-0 leading-none mt-1">Delete File</h3>
          </div>

          <p className="text-center text-[13px] text-white/70 leading-relaxed m-0 px-2 mb-8 max-w-[90%] mx-auto">
            This will permanently delete the file from your computer and clear it from your progress list.
          </p>

          <div className="flex justify-center gap-6 w-full">
            <button
              className="py-2.5 px-8 text-sm font-medium text-white/80 hover:text-white bg-white/10 hover:bg-white/20 rounded-full transition-colors border-none cursor-pointer"
              onClick={onCloseDeleteConfirm}
            >
              Cancel
            </button>
            <button
              className="py-2.5 px-8 text-sm font-medium text-white/90 hover:text-white bg-white/10 hover:bg-white/20 rounded-full transition-colors border-none cursor-pointer"
              onClick={() => {
                if (deleteConfirm) {
                  onConfirmDelete(deleteConfirm);
                }
                onCloseDeleteConfirm();
              }}
            >
              Delete
            </button>
          </div>
        </div>
      </div>

      {/* ── Dead Stream Notification Modal ── */}
      <div
        className={`fixed inset-0 z-[1000] flex items-center justify-center ${deadStreamNotify ? "pointer-events-auto" : "pointer-events-none"}`}
      >
        <div
          className={`absolute inset-0 transition-all duration-300 ease-out ${deadStreamNotify
            ? "bg-black/60 opacity-100"
            : "bg-transparent opacity-0 pointer-events-none"}`}
          onClick={onCloseDeadStream}
        ></div>

        <div
          className={`glass-panel relative z-10 mx-4 w-full max-w-[480px] shadow-2xl shadow-black/50 transition-all duration-300 ease-out ${deadStreamNotify ? "scale-100 opacity-100" : "scale-95 opacity-0"} flex flex-col p-8`}
        >
          <div className="flex items-center justify-center gap-2.5 mb-4">
            <AlertCircle className="w-5 h-5 text-white" />
            <h3 className="text-lg font-medium text-white tracking-wide m-0 leading-none mt-1">Dead Stream</h3>
          </div>

          <p className="text-center text-[13px] text-white/70 leading-relaxed m-0 px-2 mb-8 max-w-[90%] mx-auto">
            "{deadStreamNotify?.streamName}" is currently offline or unplayable.
          </p>

          <div className="flex justify-center gap-6 w-full">
            <button
              className="py-2.5 px-8 text-sm font-medium text-white/80 hover:text-white bg-white/10 hover:bg-white/20 rounded-full transition-colors border-none cursor-pointer"
              onClick={onCloseDeadStream}
            >
              {deadStreamNotify?.hasNext ? 'Cancel' : 'Dismiss'}
            </button>
            {deadStreamNotify?.hasNext && (
              <button
                className="py-2.5 px-8 text-sm font-medium text-white/90 hover:text-white bg-white/10 hover:bg-white/20 rounded-full transition-colors border-none cursor-pointer"
                onClick={() => {
                  onCloseDeadStream();
                  onSkipDeadStreamNext();
                }}
              >
                Skip to Next
              </button>
            )}
          </div>
        </div>
      </div>

      {/* ── Restricted Media Notification Modal (Dead Stream UI style) ── */}
      <div
        className={`fixed inset-0 z-[1000] flex items-center justify-center ${restrictedMediaNotify ? "pointer-events-auto" : "pointer-events-none"}`}
      >
        <div
          className={`absolute inset-0 transition-all duration-300 ease-out ${restrictedMediaNotify
            ? "bg-black/60 opacity-100"
            : "bg-transparent opacity-0 pointer-events-none"}`}
          onClick={onCloseRestrictedMedia}
        ></div>

        <div
          className={`glass-panel relative z-10 mx-4 w-full max-w-[480px] shadow-2xl shadow-black/50 transition-all duration-300 ease-out ${restrictedMediaNotify ? "scale-100 opacity-100" : "scale-95 opacity-0"} flex flex-col p-8`}
        >
          <div className="flex items-center justify-center gap-2.5 mb-4">
            <AlertCircle className="w-5 h-5 text-white" />
            <h3 className="text-lg font-medium text-white tracking-wide m-0 leading-none mt-1">
              {restrictedMediaNotify?.title || "Restricted Content"}
            </h3>
          </div>

          <p className="text-center text-[13px] text-white/70 leading-relaxed m-0 px-2 mb-8 max-w-[90%] mx-auto">
            {restrictedMediaNotify?.message || "This content is restricted and cannot be played without authentication."}
          </p>

          <div className="flex justify-center gap-6 w-full">
            <button
              className="py-2.5 px-8 text-sm font-medium text-white/80 hover:text-white bg-white/10 hover:bg-white/20 rounded-full transition-colors border-none cursor-pointer"
              onClick={onCloseRestrictedMedia}
            >
              Dismiss
            </button>
          </div>
        </div>
      </div>

      {/* ── No Valid Media Found Modal ── */}
      <div
        className={`fixed inset-0 z-[1000] flex items-center justify-center ${scrapeFailedNotify ? "pointer-events-auto" : "pointer-events-none"}`}
      >
        <div
          className={`absolute inset-0 transition-all duration-300 ease-out ${scrapeFailedNotify
            ? "bg-black/60 opacity-100"
            : "bg-transparent opacity-0 pointer-events-none"}`}
          onClick={onCloseScrapeFailed}
        ></div>

        <div
          className={`glass-panel relative z-10 mx-4 w-full max-w-[480px] shadow-2xl shadow-black/50 transition-all duration-300 ease-out ${scrapeFailedNotify ? "scale-100 opacity-100" : "scale-95 opacity-0"} flex flex-col p-8`}
        >
          <div className="flex items-center justify-center gap-2.5 mb-4">
            <AlertCircle className="w-5 h-5 text-white" />
            <h3 className="text-lg font-medium text-white tracking-wide m-0 leading-none mt-1">No Media Found</h3>
          </div>

          <p className="text-center text-[13px] text-white/70 leading-relaxed m-0 px-2 mb-8 max-w-[90%] mx-auto">
            {scrapeFailedNotify?.reason || "No valid media link could be found for this page."}
          </p>

          <div className="flex justify-center gap-6 w-full">
            <button
              className="py-2.5 px-8 text-sm font-medium text-white/80 hover:text-white bg-white/10 hover:bg-white/20 rounded-full transition-colors border-none cursor-pointer"
              onClick={onCloseScrapeFailed}
            >
              Dismiss
            </button>
            {scrapeFailedNotify?.url && (
              <button
                className="py-2.5 px-8 text-sm font-medium text-white/90 hover:text-white bg-white/10 hover:bg-white/20 rounded-full transition-colors border-none cursor-pointer"
                onClick={() => {
                  const retryUrl = scrapeFailedNotify.url;
                  onCloseScrapeFailed();
                  onRetryScrapeFailed(retryUrl);
                }}
              >
                Retry
              </button>
            )}
          </div>
        </div>
      </div>

      {/* ── Rate Limit Error Modal ── */}
      <div
        className={`fixed inset-0 z-[1000] flex items-center justify-center ${ytdlpRateLimitNotify ? "pointer-events-auto" : "pointer-events-none"}`}
      >
        <div
          className={`absolute inset-0 transition-all duration-300 ease-out ${ytdlpRateLimitNotify
            ? "bg-black/60 opacity-100"
            : "bg-transparent opacity-0 pointer-events-none"}`}
          onClick={onCloseRateLimit}
        ></div>

        <div
          className={`glass-panel relative z-10 mx-4 w-full max-w-[480px] shadow-2xl shadow-black/50 transition-all duration-300 ease-out ${ytdlpRateLimitNotify ? "scale-100 opacity-100" : "scale-95 opacity-0"} flex flex-col p-8`}
        >
          <div className="flex items-center justify-center gap-2.5 mb-4">
            <AlertCircle className="w-5 h-5 text-red-400" />
            <h3 className="text-lg font-medium text-white tracking-wide m-0 leading-none mt-1">Extraction Blocked</h3>
          </div>

          <div className="flex flex-col gap-2 mb-8 items-center text-center">
            <p className="text-[14px] text-white/90 leading-relaxed m-0 px-2 max-w-[90%] mx-auto font-medium">
              YouTube is currently rate-limiting your connection (HTTP 429).
            </p>
            <p className="text-[13px] text-white/60 leading-relaxed m-0 px-2 max-w-[90%] mx-auto">
              Try connecting to a VPN or waiting a few minutes to resolve this issue.
            </p>
          </div>

          <div className="flex justify-center gap-6 w-full">
            <button
              className="py-2.5 px-8 text-sm font-medium text-white/90 hover:text-white bg-white/10 hover:bg-white/20 rounded-full transition-colors border-none cursor-pointer"
              onClick={onCloseRateLimit}
            >
              Dismiss
            </button>
          </div>
        </div>
      </div>
    </>
  );
};
