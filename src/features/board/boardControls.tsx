import type { ReactNode } from "react";
import { useGameStore } from "./gameStore";
import { t } from "../../i18n/i18n";
import { MULTI_PV } from "../../engine/engine-state";
import { PLAY_RULES, RULE_LABEL } from "../../core/model/rules";
import { ANALYSIS_SEC_CHOICES, useSettingsStore } from "../settings/settingsStore";
import {
  Chip,
  ChipGroup,
  DurationField,
  Segmented,
  Stepper,
  Switch,
} from "../../components/controls";
import { ANALYSIS_TIME_SPEC } from "../../core/settings/duration";

/**
 * 보드 분석 설정의 조작부 — 예전에 설정 화면의 「자주 쓰는 설정」에 있던 것들이다.
 *
 * 규칙은 `gameStore` 가, 분석 값(분석 시간 · 후보 수 · 정지하면 최선수 두기)은 설정 스토어가 주인이다. 화면만
 * 옮겼고 주인은 그대로라 두 곳에 같은 값이 생기지 않는다. 예전 [대국] 탭의 줄(컴퓨터 색 · 착수 시간 · 레벨 ·
 * 개시)은 봇 대국 화면이 대신한다(2026-12-12).
 */

/**
 * 규칙 — 데스크톱(Z4)의 네이티브 · 원격 엔진은 가중치 넷을 다 읽으므로 프리스타일 · 스탠다드도 고른다. 웹은 렌주
 * 가중치만 실어서 이 줄을 그리지 않는다(분석 설정 카드가 데스크톱에서만 부른다). 개시 방식(RIF · 교환)은 [대국] 탭과
 * 함께 봇 대국으로 옮겼다 — 분석 판에는 개시 절차가 없다.
 */
export function RuleControl() {
  const rule = useGameStore((s) => s.rule);
  const ruleNotice = useGameStore((s) => s.ruleNotice);
  const setRule = useGameStore((s) => s.setRule);
  return (
    <div className="stack">
      <ChipGroup label={t("규칙")}>
        {PLAY_RULES.map((r) => (
          <Chip key={r} on={rule === r} onClick={() => setRule(r)}>
            {RULE_LABEL[r]}
          </Chip>
        ))}
      </ChipGroup>
      {ruleNotice && (
        <p className="panel__hint" data-k="rule-notice" role="status">
          {ruleNotice}
        </p>
      )}
    </div>
  );
}

const secLabel = (s: number) => (s === 0 ? t("무제한") : t("{n}초", { n: s }));

const ANALYSIS_PRESETS_MS = ANALYSIS_SEC_CHOICES.map((s) => s * 1000);

/** 분석 시간 — 눈금(무제한 · 5 · 10 · 30 · 60초) 밖의 시간은 「직접」 칸에(정수 초). */
export function AnalysisTimeControl() {
  const v = useSettingsStore((s) => s.analysisSec);
  const update = useSettingsStore((s) => s.update);
  return (
    <div className="timepick">
      <Segmented
        label={t("분석 시간")}
        value={v}
        options={ANALYSIS_SEC_CHOICES.map((s) => ({ value: s, label: secLabel(s) }))}
        onChange={(analysisSec) => update({ analysisSec })}
      />
      <DurationField
        label={t("분석 시간")}
        valueMs={v * 1000}
        spec={ANALYSIS_TIME_SPEC}
        presetsMs={ANALYSIS_PRESETS_MS}
        onCommit={(ms) => update({ analysisSec: ms / 1000 })}
      />
    </div>
  );
}

export function MultiPvControl() {
  const v = useSettingsStore((s) => s.multiPv);
  const update = useSettingsStore((s) => s.update);
  return (
    <Stepper
      label={t("후보 수")}
      value={v}
      min={MULTI_PV.min}
      max={MULTI_PV.max}
      onChange={(multiPv) => update({ multiPv })}
    />
  );
}

export function PlayBestOnStopControl() {
  const on = useSettingsStore((s) => s.playBestOnStop);
  const update = useSettingsStore((s) => s.update);
  return (
    <Switch
      label={t("정지하면 최선수 두기")}
      on={on}
      onChange={(playBestOnStop) => update({ playBestOnStop })}
    />
  );
}

/** 탭 안의 한 줄 — 이름 · 설명 · 조작부. 설정 화면의 `.srow` 와 같은 모양을 빌린다. */
export function Row({
  label,
  note,
  wide,
  id,
  children,
}: {
  label: string;
  note?: string;
  wide?: boolean;
  id: string;
  children: ReactNode;
}) {
  return (
    <div className="srow srow--panel" data-row={id} data-wide={wide || undefined}>
      {/* 설명은 툴팁 — 화면에는 이름만. */}
      <div className="srow__text" title={note}>
        <span className="srow__label">{label}</span>
      </div>
      <div className="srow__control">{children}</div>
    </div>
  );
}
