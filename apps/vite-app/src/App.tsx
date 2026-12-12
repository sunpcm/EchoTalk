/**
 * 应用根组件。
 * Phase 4: Dashboard（推荐场景 + 每日进度 + 技能树）与 Session 视图切换。
 * Phase 5: 设置抽屉 + 设置水合。
 * Phase 7: DocChat 设置视图。
 */

import React, { useEffect, useLayoutEffect, useState } from "react";
import { useAppStore } from "@/store/appStore";
import {
  canStartConversationSession,
  isStartingConversationSession,
} from "@/store/conversationState";
import { useSettingsStore, applyThemeAttr } from "@/store/settings";
import { Dashboard } from "@/components/dashboard/Dashboard";
import { createDashboardProgress } from "@/data/dashboard-progress";
import { VoiceInterface } from "@/components/session/VoiceInterface";
import { SettingsDrawer } from "@/components/settings/SettingsDrawer";
import { DocChatSetup } from "@/components/doc-chat/DocChatSetup";

const App = () => {
  const appView = useAppStore((s) => s.appView);
  const fetchSettings = useSettingsStore((s) => s.fetchSettings);
  const theme = useSettingsStore((s) => s.theme);
  const [drawerOpen, setDrawerOpen] = useState(false);
  // 结束请求可能晚于首页卸载。通知随 App 存活，订阅仍随各自页面卸载。
  const [dashboardProgress] = useState(createDashboardProgress);

  const openSettings = () => {
    // 点击可能来自启动前的旧渲染，按事件发生时的同一份导航和会话状态判断。
    const state = useAppStore.getState();
    if (state.appView === "dashboard" && canStartConversationSession(state)) {
      setDrawerOpen(true);
    }
  };

  useLayoutEffect(() => {
    if (!drawerOpen) return;
    // 原生对话框会拦住页面操作。同步拦截同一批次或其他入口的启动，关窗不续跑。
    const cancelStartup = () => {
      const state = useAppStore.getState();
      if (isStartingConversationSession(state)) state.goHome();
    };
    const unsubscribe = useAppStore.subscribe(cancelStartup);
    cancelStartup();
    return unsubscribe;
  }, [drawerOpen]);

  // Phase 5: 应用启动时水合用户设置
  useEffect(() => {
    void fetchSettings();
  }, [fetchSettings]);

  // Phase 8: 启动只对齐 store 与 <html data-theme>，不通过 setTheme 触发后台 PUT
  useEffect(() => {
    applyThemeAttr(theme);
  }, [theme]);

  return (
    <div
      className="bg-bg min-h-screen px-4"
      style={{
        paddingTop: "max(1.5rem, env(safe-area-inset-top))",
        paddingBottom: "max(1.5rem, env(safe-area-inset-bottom))",
        paddingLeft: "max(1rem, env(safe-area-inset-left))",
        paddingRight: "max(1rem, env(safe-area-inset-right))",
      }}
    >
      <main className="mx-auto max-w-[66rem]">
        {appView === "dashboard" ? (
          <Dashboard onOpenSettings={openSettings} progress={dashboardProgress} />
        ) : appView === "doc-chat-setup" ? (
          <DocChatSetup />
        ) : (
          !drawerOpen && <VoiceInterface />
        )}
      </main>
      <SettingsDrawer open={drawerOpen} onClose={() => setDrawerOpen(false)} />
    </div>
  );
};

export default App;
