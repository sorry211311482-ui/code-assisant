import AppKit
import SwiftUI

final class CodeAssistantAppDelegate: NSObject, NSApplicationDelegate {
    var onTerminate: (() -> Void)?

    func applicationDidFinishLaunching(_ notification: Notification) {
        NSApplication.shared.setActivationPolicy(.regular)
        NSApplication.shared.activate(ignoringOtherApps: true)
    }

    func applicationWillTerminate(_ notification: Notification) {
        onTerminate?()
    }

    func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool {
        true
    }
}

@main
struct CodeAssistantApp: App {
    @NSApplicationDelegateAdaptor(CodeAssistantAppDelegate.self) private var appDelegate
    @State private var viewModel = AppViewModel()

    var body: some Scene {
        WindowGroup("CodeAssistant") {
            ContentView(viewModel: viewModel)
                .frame(minWidth: 960, minHeight: 620)
                .onAppear {
                    let vm = viewModel
                    appDelegate.onTerminate = {
                        vm.shutdownBackendSynchronously()
                    }
                }
        }
        .defaultSize(width: 1360, height: 840)
        .windowToolbarStyle(.unified(showsTitle: false))
        .commands {
            CommandGroup(after: .newItem) {
                Button("添加本地仓库…") {
                    viewModel.presentFolderPicker()
                }
                .keyboardShortcut("o", modifiers: [.command])

                Button("刷新代码地图") {
                    Task { await viewModel.refreshCurrentMap() }
                }
                .keyboardShortcut("r", modifiers: [.command])
            }

            CommandGroup(after: .textEditing) {
                Button("搜索模块节点") {
                    NotificationCenter.default.post(name: .focusSearchField, object: nil)
                }
                .keyboardShortcut("f", modifiers: [.command])
            }

            CommandMenu("画布") {
                Button("返回模块总览") {
                    viewModel.returnToOverview()
                }
                .keyboardShortcut("[", modifiers: [.command])
                .disabled(viewModel.mapLevel.isOverview)

                Divider()

                Button("放大") {
                    viewModel.zoomIn()
                }
                .keyboardShortcut("+", modifiers: [.command])

                Button("缩小") {
                    viewModel.zoomOut()
                }
                .keyboardShortcut("-", modifiers: [.command])

                Button("适应画布") {
                    viewModel.requestFitToView()
                }
                .keyboardShortcut("0", modifiers: [.command])
            }
        }
    }
}
