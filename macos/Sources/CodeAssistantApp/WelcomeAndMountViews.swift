import CodeAssistantCore
import SwiftUI

struct WelcomeView: View {
    let onChooseFolder: () -> Void

    var body: some View {
        VStack(spacing: 18) {
            ZStack {
                RoundedRectangle(cornerRadius: 18, style: .continuous)
                    .fill(Color(nsColor: .controlBackgroundColor))
                    .frame(width: 68, height: 68)
                    .overlay(
                        RoundedRectangle(cornerRadius: 18, style: .continuous)
                            .strokeBorder(Color(nsColor: .separatorColor).opacity(0.65), lineWidth: 1)
                    )
                    .shadow(color: .black.opacity(0.06), radius: 10, x: 0, y: 4)

                Image(systemName: "point.3.connected.trianglepath.dotted")
                    .font(.system(size: 28, weight: .medium))
                    .foregroundStyle(Color.accentColor)
            }

            VStack(spacing: 6) {
                Text("选择代码仓，生成核心架构地图")
                    .font(.system(size: 20, weight: .semibold))
                    .foregroundStyle(.primary)

                Text("自动过滤配置与胶水文件，一屏看清核心模块依赖与调用链路")
                    .font(.system(size: 13))
                    .foregroundStyle(.secondary)
            }

            Button(action: onChooseFolder) {
                Label("选择本地文件夹…", systemImage: "folder.badge.plus")
                    .font(.system(size: 13.5, weight: .medium))
                    .padding(.horizontal, 10)
                    .padding(.vertical, 3)
            }
            .buttonStyle(.borderedProminent)
            .controlSize(.large)
            .padding(.top, 4)
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .background(Color(nsColor: .windowBackgroundColor))
    }
}

struct MountRepoSheet: View {
    let folderURL: URL
    let isSubmitting: Bool
    let errorMessage: String?
    let onConfirm: (String, RepoRole, LanguageHint?) -> Void
    let onCancel: () -> Void

    @State private var name: String
    @State private var role: RepoRole = .reference
    @State private var languageSelection: String = "auto"

    init(
        folderURL: URL,
        isSubmitting: Bool,
        errorMessage: String?,
        onConfirm: @escaping (String, RepoRole, LanguageHint?) -> Void,
        onCancel: @escaping () -> Void
    ) {
        self.folderURL = folderURL
        self.isSubmitting = isSubmitting
        self.errorMessage = errorMessage
        self.onConfirm = onConfirm
        self.onCancel = onCancel
        _name = State(initialValue: folderURL.lastPathComponent)
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 18) {
            VStack(alignment: .leading, spacing: 4) {
                Text("添加本地代码仓")
                    .font(.system(size: 16, weight: .semibold))
                Text(folderURL.path)
                    .font(.system(size: 11.5, design: .monospaced))
                    .foregroundStyle(.secondary)
                    .lineLimit(2)
                    .truncationMode(.middle)
            }

            VStack(alignment: .leading, spacing: 6) {
                Text("仓库名称")
                    .font(.system(size: 12, weight: .medium))
                    .foregroundStyle(.secondary)
                TextField("例如：pi", text: $name)
                    .textFieldStyle(.roundedBorder)
            }

            VStack(alignment: .leading, spacing: 8) {
                Text("仓库角色")
                    .font(.system(size: 12, weight: .medium))
                    .foregroundStyle(.secondary)

                Picker("仓库角色", selection: $role) {
                    ForEach(RepoRole.allCases) { option in
                        Text(option.displayTitle).tag(option)
                    }
                }
                .pickerStyle(.segmented)
                .labelsHidden()

                Text(
                    role == .reference
                        ? "严格只读：仅用于阅读与学习，服务端自动拦截任何文件写入。"
                        : "工作仓：支持后续对照分析与经你显式确认的补丁写入。"
                )
                .font(.system(size: 11.5))
                .foregroundStyle(.secondary)
            }

            VStack(alignment: .leading, spacing: 6) {
                Text("主要语言（可选）")
                    .font(.system(size: 12, weight: .medium))
                    .foregroundStyle(.secondary)

                Picker("主要语言", selection: $languageSelection) {
                    Text("自动检测").tag("auto")
                    Text("Python").tag(LanguageHint.python.rawValue)
                    Text("TypeScript").tag(LanguageHint.typescript.rawValue)
                    Text("混合").tag(LanguageHint.mixed.rawValue)
                }
                .pickerStyle(.segmented)
                .labelsHidden()
            }

            if let errorMessage {
                Text(errorMessage)
                    .font(.system(size: 12))
                    .foregroundStyle(.red)
                    .fixedSize(horizontal: false, vertical: true)
            }

            HStack {
                Spacer()
                Button("取消", action: onCancel)
                    .keyboardShortcut(.cancelAction)
                    .disabled(isSubmitting)

                Button {
                    let hint = LanguageHint(rawValue: languageSelection)
                    onConfirm(name, role, hint)
                } label: {
                    if isSubmitting {
                        ProgressView().controlSize(.small)
                    } else {
                        Text("挂载并生成地图")
                    }
                }
                .buttonStyle(.borderedProminent)
                .keyboardShortcut(.defaultAction)
                .disabled(isSubmitting || name.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
            }
            .padding(.top, 4)
        }
        .padding(22)
        .frame(width: 440)
    }
}
