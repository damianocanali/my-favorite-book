// Subscription paywall. Shows the current offering's packages with
// magical card design, Apple's required auto-renewal disclosure, and
// Terms of Use + Privacy Policy links — all mandatory for App Store
// approval under guideline 3.1.2 (Subscriptions).
import SwiftUI
import StoreKit
import RevenueCat

struct PaywallView: View {
    /// Where the paywall was opened from — drives the headline copy.
    /// `.celebration` is shown right after a kid saves their first book
    /// (peak emotional moment for the upsell); `.standard` is the
    /// regular entry from the account screen.
    enum Context { case standard, celebration }

    var context: Context = .standard

    @Environment(SubscriptionStore.self) private var subs
    @Environment(AuthStore.self) private var auth
    @Environment(\.dismiss) private var dismiss

    @State private var purchasing: String?
    @State private var error: String?
    @State private var confettiTrigger = 0
    // Grown-up check before a subscription purchase or a code. `pending`
    // holds what was tapped until the gate is solved.
    private enum GatedAction { case buy(Package), redeemCode }
    @State private var showParentalGate = false
    @State private var pending: GatedAction?
    @State private var showCodeRedemption = false

    var body: some View {
        // Every entry point is hidden from a class account; this is the
        // backstop. No plans, prices or restore — a neutral line instead.
        if auth.isStudent {
            classAccountNotice
        } else {
            paywall
        }
    }

    private var classAccountNotice: some View {
        ZStack {
            CosmicBackground()
            VStack(spacing: 16) {
                Mascot(mood: .welcome, size: 96)
                Text("That's all for today. Ask your teacher.")
                    .font(.system(.title3, design: .rounded).bold())
                    .foregroundStyle(.white)
                    .multilineTextAlignment(.center)
                SparkleButton(action: { dismiss() }) { Text("Okay") }
                    .padding(.top, 8)
            }
            .padding(28)
            .frame(maxWidth: ContentWidth.form)
        }
    }

    private var paywall: some View {
        ZStack {
            CosmicBackground()
            Confetti(trigger: confettiTrigger).allowsHitTesting(false)
            ScrollView {
                VStack(spacing: 24) {
                    header
                    benefits
                    if let packages = subs.currentOffering?.availablePackages, !packages.isEmpty {
                        plans(packages: packages)
                    } else if subs.loading {
                        ProgressView().tint(.white).padding(.top, 24)
                    } else {
                        Text("No plans available right now. Try again in a moment.")
                            .font(.footnote)
                            .foregroundStyle(.white.opacity(0.7))
                            .padding(.top, 12)
                    }

                    if let error {
                        Text(error)
                            .font(.footnote)
                            .foregroundStyle(.red.opacity(0.9))
                            .padding(.horizontal)
                    }

                    legal

                    Button("Restore purchases") {
                        Task { await subs.restore() }
                    }
                    .foregroundStyle(.white.opacity(0.7))
                    .padding(.top, 4)

                    Button {
                        pending = .redeemCode
                        showParentalGate = true
                    } label: {
                        Text(AppText("paywall.redeem_code", defaultValue: "Redeem a code"))
                    }
                    .foregroundStyle(.white.opacity(0.7))
                }
                .padding(.bottom, 32)
                .padding(.top, 12)
            }
        }
        .toolbar {
            ToolbarItem(placement: .topBarLeading) {
                Button("Close") { dismiss() }.foregroundStyle(.white)
            }
        }
        .toolbarBackground(.hidden, for: .navigationBar)
        .parentalGate(isPresented: $showParentalGate) {
            let action = pending
            pending = nil
            switch action {
            case .buy(let pkg)?:
                Task { await purchase(pkg) }
            case .redeemCode?:
                // The gate is itself a sheet and has to be gone before
                // Apple's can come up.
                Task {
                    try? await Task.sleep(for: .milliseconds(600))
                    showCodeRedemption = true
                }
            case nil:
                break
            }
        }
        // Apple's own sheet, the only way an app may accept a code that
        // unlocks a subscription (Guideline 3.1.1). Codes are created in App
        // Store Connect: docs/runbooks/promo-codes.md.
        .offerCodeRedemption(isPresented: $showCodeRedemption) { result in
            switch result {
            case .success:
                Task { await subs.syncRedeemedCode() }
            case .failure(let failure):
                // Closing the sheet without a code is not an error.
                if case .userCancelled? = failure as? StoreKit.StoreKitError { return }
                self.error = failure.localizedDescription
            }
        }
        .task { await subs.refresh() }
        // A redeemed code reaches RevenueCat a moment after the sheet closes,
        // so listen for it: isPaid then flips and the paywall dismisses.
        .task { await subs.followCustomerInfo() }
        .onChange(of: subs.isPaid) { _, paid in
            if paid { dismiss() }
        }
    }

    // MARK: - Sections

    private var header: some View {
        VStack(spacing: 8) {
            Text(context == .celebration ? "🎉" : "✨")
                .font(.system(size: 64))

            Text(context == .celebration
                 ? "Your first book is done!"
                 : "Unlock the full magic")
                .font(.system(size: 28, weight: .heavy, design: .rounded))
                .foregroundStyle(
                    LinearGradient(colors: [.cyan, .purple, .pink],
                                   startPoint: .topLeading, endPoint: .bottomTrailing)
                )
                .multilineTextAlignment(.center)

            Text(context == .celebration
                 ? "Amazing work! Keep the magic going with unlimited books, illustrations, and printing."
                 : "More stories, more illustrations, more pages — and the same parent-safe Story Buddy.")
                .font(.subheadline)
                .foregroundStyle(.white.opacity(0.75))
                .multilineTextAlignment(.center)
                .padding(.horizontal, 24)
        }
        .onAppear {
            if context == .celebration {
                // Fire a confetti burst on entry, paired with a success
                // haptic — the kid just finished a book and we want
                // this moment to feel like a reward, not a wall.
                confettiTrigger &+= 1
            }
        }
    }

    private var benefits: some View {
        VStack(alignment: .leading, spacing: 10) {
            benefit("📚", "Unlimited books")
            // Every line here is a promise attached to a subscription, and App
            // Review rejects claims the app doesn't back up. Three weren't true:
            // there are no kid profiles, illustrations are capped at 50 a day
            // (DAILY_IMAGE_LIMIT), and the iOS app has no voice input — it reads
            // aloud, but nothing listens.
            benefit("🎨", "Up to 50 AI illustrations a day")
            benefit("🔊", "Read-aloud stories")
            benefit("📖", "Print real hardcover and softcover books")
        }
        .padding(20)
        .background(.white.opacity(0.06), in: RoundedRectangle(cornerRadius: 18))
        .padding(.horizontal)
    }

    private func benefit(_ emoji: String, _ text: String) -> some View {
        HStack(spacing: 12) {
            Text(emoji).font(.title3)
            Text(text).foregroundStyle(.white)
            Spacer()
        }
    }

    private func plans(packages: [Package]) -> some View {
        // Adaptive grid: a single column on a narrow sheet (iPhone, or an
        // iPad form sheet), side-by-side cards if shown at a wider width.
        LazyVGrid(columns: [GridItem(.adaptive(minimum: 300, maximum: 400), spacing: 12)], spacing: 12) {
            ForEach(packages, id: \.identifier) { pkg in
                planCard(package: pkg)
            }
        }
        .padding(.horizontal)
    }

    private func planCard(package: Package) -> some View {
        let isBest = package.packageType == .annual
        let savings = isBest ? "Best value" : nil

        return Button {
            pending = .buy(package)
            showParentalGate = true
        } label: {
            VStack(alignment: .leading, spacing: 6) {
                HStack {
                    Text(package.storeProduct.localizedTitle)
                        .font(.headline)
                        .foregroundStyle(.white)
                    Spacer()
                    if let savings {
                        Text(savings)
                            .font(.caption.bold())
                            .padding(.horizontal, 8).padding(.vertical, 3)
                            .background(.yellow, in: Capsule())
                            .foregroundStyle(.black)
                    }
                }
                Text(package.storeProduct.localizedDescription)
                    .font(.caption)
                    .foregroundStyle(.white.opacity(0.7))
                HStack(alignment: .firstTextBaseline, spacing: 4) {
                    Text(package.storeProduct.localizedPriceString)
                        .font(.system(.title3, design: .rounded).bold())
                        .foregroundStyle(.white)
                    Text(periodSuffix(package))
                        .font(.caption)
                        .foregroundStyle(.white.opacity(0.7))
                }
                if purchasing == package.identifier {
                    HStack {
                        ProgressView().tint(.white)
                        Text("Opening Apple Pay…")
                            .font(.caption)
                            .foregroundStyle(.white.opacity(0.7))
                    }
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(16)
            .background(
                RoundedRectangle(cornerRadius: 18)
                    .fill(isBest ? Color.purple.opacity(0.45) : Color.white.opacity(0.08))
            )
            .overlay(
                RoundedRectangle(cornerRadius: 18)
                    .strokeBorder(isBest ? Color.white.opacity(0.7) : Color.clear, lineWidth: 1.5)
            )
            .shadow(color: isBest ? .purple.opacity(0.6) : .clear, radius: 16, y: 6)
        }
        .buttonStyle(.plain)
        .disabled(purchasing != nil)
    }

    private func periodSuffix(_ package: Package) -> String {
        switch package.packageType {
        case .annual: return "/ year"
        case .monthly: return "/ month"
        case .weekly: return "/ week"
        case .lifetime: return "once"
        default: return ""
        }
    }

    private var legal: some View {
        VStack(spacing: 6) {
            Text("Subscription auto-renews unless canceled at least 24 hours before the end of the period. Manage or cancel in Settings → Apple ID → Subscriptions.")
                .font(.caption2)
                .foregroundStyle(.white.opacity(0.55))
                .multilineTextAlignment(.center)
            HStack(spacing: 14) {
                Link("Terms of Use", destination: URL(string: "https://mybooklab.app/terms")!)
                Link("Privacy Policy", destination: URL(string: "https://mybooklab.app/privacy")!)
            }
            .font(.caption2)
            .foregroundStyle(.white.opacity(0.65))
        }
        .padding(.horizontal, 28)
        .padding(.top, 4)
    }

    private func purchase(_ package: Package) async {
        purchasing = package.identifier
        error = nil
        defer { purchasing = nil }
        do { try await subs.purchase(package) }
        catch { self.error = String(appLocalized: AppText("paywall.error.purchase", defaultValue: "Couldn't complete purchase: \(error.localizedDescription)")) }
    }
}
