"use client";

import Image from "next/image";
import * as Dropdown from "@radix-ui/react-dropdown-menu";
import * as Dialog from "@radix-ui/react-dialog";
import { ArrowLeft, Ellipsis, Flag, Headset, History, Info, Maximize2, Minimize2, SquarePen, Volume2, VolumeX, X } from "lucide-react";
import { Tip } from "@/components/intern/dashboard/kit/primitives";
import styles from "./assistant.module.css";

export function AssistantMark({ size = 28 }) {
  return <Image alt="" src="/images/branding/Logo/Olentra-Logo-Without-Background.png" width={size} height={size} sizes={size + "px"} className={styles.mark} />;
}

function Control({ label, icon: Icon, ...props }) {
  return (
    <Tip content={label} side="bottom">
      <button type="button" aria-label={label} {...props}><Icon size={18} aria-hidden="true" /></button>
    </Tip>
  );
}

export default function AssistantHeader({
  history, onHistory, onBack, onClose, onNew, wide, onToggleWide, mobile,
  canSpeak, autoSpeak, onToggleSpeech, onAbout, onHelp, canHelp, blocked, loading,
}) {
  return (
    <header className={styles.header}>
      {history ? <Control label="Back to the chat" icon={ArrowLeft} onClick={onBack} /> : <AssistantMark size={30} />}
      <Dialog.Title className={styles.title}>
        {history ? "Your chats" : <>Olentra<span> Assistant</span></>}
      </Dialog.Title>
      <div className={styles.controls}>
        {!history && <Control label="Your chats" icon={History} onClick={onHistory} disabled={loading} />}
        <Control label="New chat" icon={SquarePen} onClick={onNew} disabled={blocked} />
        {!mobile && <Control label={wide ? "Make the panel narrower" : "Make the panel wider"} icon={wide ? Minimize2 : Maximize2} onClick={onToggleWide} aria-pressed={wide} />}
        <Dropdown.Root>
          <Dropdown.Trigger asChild>
            <button type="button" aria-label="More options"><Ellipsis size={20} aria-hidden="true" /></button>
          </Dropdown.Trigger>
          <Dropdown.Portal>
            <Dropdown.Content className={styles.menu} align="end" sideOffset={6} collisionPadding={10} aria-label="More options">
              {canSpeak && (
                <Dropdown.CheckboxItem checked={autoSpeak} onCheckedChange={onToggleSpeech}>
                  {autoSpeak ? <Volume2 size={17} /> : <VolumeX size={17} />}
                  Read new answers aloud
                  <span className={styles.toggle}>{autoSpeak ? "On" : "Off"}</span>
                </Dropdown.CheckboxItem>
              )}
              {onHelp && <>
                <Dropdown.Item disabled={!canHelp} onSelect={() => onHelp("talk_to_person")}><Headset size={17} />Talk to a person</Dropdown.Item>
                <Dropdown.Item disabled={!canHelp} onSelect={() => onHelp("report_problem")}><Flag size={17} />Report a problem</Dropdown.Item>
                <Dropdown.Separator className={styles.rule} />
              </>}
              <Dropdown.Item onSelect={onAbout}><Info size={17} />About Olentra Assistant</Dropdown.Item>
            </Dropdown.Content>
          </Dropdown.Portal>
        </Dropdown.Root>
        <Control label="Close assistant" icon={X} onClick={onClose} aria-keyshortcuts="Escape" />
      </div>
    </header>
  );
}
