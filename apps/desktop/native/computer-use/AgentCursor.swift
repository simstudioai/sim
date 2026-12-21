import AppKit

/// Shows the user where computer use is acting, with the agent cursor of Sim's landing page.
///
/// Every move is handed to Core Animation in one transaction and played by the window server, so no action
/// waits for it. The window takes no clicks, keyboard focus or Accessibility hits, and the app-only window
/// captures never include it.
@MainActor final class AgentCursor {
    /// The drawing's tip in its 22 × 24 view box, and its size on screen in points per unit.
    private static let tip = CGPoint(x: 1.7, y: 1.7), scale: CGFloat = 25 / 22
    /// How long the cursor stays after the last action. Longer than most pauses between an agent's actions.
    private static let linger: Duration = .seconds(10)

    private var panel: NSPanel?
    /// Nested so each layer owns one kind of motion: travel, then the hover and press, both around the tip.
    private let travel = CALayer(), hover = CALayer(), shell = CAShapeLayer()
    private var fade: Task<Void, Never>?
    private var visible = false

    /// Glides to a global screen point (origin at the top left, as Accessibility reports it), and dips there for a press.
    func move(to point: CGPoint, press: Bool) {
        guard let primary = NSScreen.screens.first else { return }
        let target = CGPoint(x: point.x, y: primary.frame.maxY - point.y)
        guard let screen = NSScreen.screens.first(where: { NSMouseInRect(target, $0.frame, false) }) else { return }
        let panel = self.panel ?? makePanel()
        self.panel = panel
        // One window per display at most: a window spanning displays is drawn on only one of them.
        let sameScreen = panel.frame == screen.frame
        let still = NSWorkspace.shared.accessibilityDisplayShouldReduceMotion
        let start = travel.position
        let end = CGPoint(x: target.x - screen.frame.minX, y: target.y - screen.frame.minY)

        CATransaction.begin()
        CATransaction.setDisableActions(true)
        if !sameScreen { panel.setFrame(screen.frame, display: false); travel.removeAllAnimations() }
        for layer in hover.sublayers ?? [] { layer.contentsScale = screen.backingScaleFactor }
        travel.position = end
        let glides = visible && sameScreen && !still
        let arrival = glides ? glide(from: start, to: end) : 0
        if !visible { travel.opacity = 1; travel.add(Self.basic("opacity", from: 0, to: 1, duration: 0.15), forKey: "opacity") }
        settleHover(still: still, after: arrival)
        if press, !still { dip(after: arrival) }
        panel.orderFrontRegardless()
        CATransaction.commit()
        // The next action may keep the main thread busy, so the move is sent to the window server now.
        CATransaction.flush()
        visible = true
        scheduleHide()
    }

    /// Fades out, as when typing starts, so the cursor never covers the text.
    func hide() {
        fade?.cancel()
        guard visible else { return }
        visible = false
        CATransaction.begin()
        CATransaction.setDisableActions(true)
        travel.opacity = 0
        travel.add(Self.basic("opacity", from: 1, to: 0, duration: 0.2), forKey: "opacity")
        CATransaction.commit()
        CATransaction.flush()
        fade = Task { [weak self] in
            try? await Task.sleep(for: .milliseconds(250))
            guard let self, !Task.isCancelled, !self.visible else { return }
            self.hover.removeAllAnimations()
            self.panel?.orderOut(nil)
        }
    }

    private func scheduleHide() {
        fade?.cancel()
        fade = Task { [weak self] in
            try? await Task.sleep(for: Self.linger)
            guard !Task.isCancelled else { return }
            self?.hide()
        }
    }

    /// Adds a move that leaves quickly and settles without a bounce, along one shallow arc, and returns when it
    /// has all but arrived. Moves are additive: one that starts mid-flight bends the path instead of restarting it.
    private func glide(from start: CGPoint, to end: CGPoint) -> CFTimeInterval {
        let dx = end.x - start.x, dy = end.y - start.y, distance = hypot(dx, dy)
        guard distance > 1 else { return 0 }
        // Critically damped: 90% of the way in about 3.9 / rate seconds, 0.2 s nearby and 0.3 s across a display.
        let rate = max(13, 20 - distance / 150)
        let bend = min(distance * 0.12, 36) * (dx < 0 ? -1 : 1), samples = 30, duration = 9 / rate
        let animation = CAKeyframeAnimation(keyPath: "position")
        animation.values = (0...samples).map { index in
            let time = duration * Double(index) / Double(samples)
            // Exactly 1 at the end, so removing the animation moves nothing.
            let progress = index == samples ? 1 : 1 - (1 + rate * time) * exp(-rate * time)
            let arc = 4 * progress * (1 - progress) * bend, left = 1 - progress
            return NSValue(point: CGPoint(x: -dx * left - dy / distance * arc, y: -dy * left + dx / distance * arc))
        }
        animation.duration = duration
        animation.isAdditive = true
        travel.add(animation, forKey: nil)
        return 3.9 / rate
    }

    /// Returns the hover to rest, then floats gently until the cursor fades, so a thinking agent never looks stuck.
    private func settleHover(still: Bool, after delay: CFTimeInterval) {
        let offset = hover.presentation()?.position.y ?? 0
        hover.removeAnimation(forKey: "float")
        guard !still else { return }
        if abs(offset) > 0.1 { hover.add(Self.basic("position.y", from: offset, to: 0, duration: 0.15), forKey: "rest") }
        let float = Self.basic("position.y", from: 0, to: 4, duration: 1.2)
        float.autoreverses = true
        float.repeatCount = .infinity
        float.beginTime = hover.convertTime(CACurrentMediaTime(), from: nil) + delay + 0.6
        hover.add(float, forKey: "float")
    }

    private func dip(after delay: CFTimeInterval) {
        let begin = hover.convertTime(CACurrentMediaTime(), from: nil) + delay
        let dip = CAKeyframeAnimation(keyPath: "transform.scale")
        dip.values = [1, 0.86, 1]
        dip.timingFunctions = [CAMediaTimingFunction(name: .easeOut), CAMediaTimingFunction(name: .easeInEaseOut)]
        dip.duration = 0.2
        dip.beginTime = begin
        hover.add(dip, forKey: "dip")
        let edge = Self.basic("strokeColor", from: NSColor.black.cgColor, to: shell.strokeColor as Any, duration: 0.4)
        edge.beginTime = begin
        shell.add(edge, forKey: "edge")
    }

    private static func basic(_ keyPath: String, from: Any, to: Any, duration: CFTimeInterval) -> CABasicAnimation {
        let animation = CABasicAnimation(keyPath: keyPath)
        animation.fromValue = from; animation.toValue = to; animation.duration = duration
        animation.timingFunction = CAMediaTimingFunction(name: .easeInEaseOut)
        return animation
    }

    private func makePanel() -> NSPanel {
        // A helper run outside its bundle starts as a process that may not show windows.
        NSApplication.shared.setActivationPolicy(.accessory)
        let panel = NSPanel(contentRect: .zero, styleMask: [.borderless, .nonactivatingPanel], backing: .buffered, defer: false)
        panel.isOpaque = false
        panel.backgroundColor = .clear
        panel.hasShadow = false
        panel.hidesOnDeactivate = false
        panel.isReleasedWhenClosed = false
        panel.animationBehavior = .none
        panel.ignoresMouseEvents = true
        panel.setAccessibilityElement(false)
        // Above menus, which the agent also uses.
        panel.level = NSWindow.Level(rawValue: Int(CGWindowLevelForKey(.popUpMenuWindow)) + 1)
        panel.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary, .stationary, .ignoresCycle]
        let view = NSView()
        view.wantsLayer = true
        view.setAccessibilityElement(false)
        panel.contentView = view

        let outline = Self.path("M2.65 1.6C1.9 1.2 1.2 1.9 1.45 2.7L6.75 19.4C7 20.3 8.25 20.3 8.6 19.4L11.1 12.9L17.75 10.8C18.6 10.5 18.8 9.3 17.95 8.8Z")
        let ink = NSColor(red: 10 / 255, green: 10 / 255, blue: 10 / 255, alpha: 1)
        let surface = CAShapeLayer(), facet = CAShapeLayer(), fold = CAShapeLayer()
        surface.path = outline
        surface.fillColor = NSColor.white.withAlphaComponent(0.96).cgColor
        surface.shadowPath = outline
        surface.shadowOpacity = 0.24; surface.shadowRadius = 2.5; surface.shadowOffset = CGSize(width: 0, height: -2)
        facet.path = Self.path("M2.1 1.8L11.1 12.9L7.7 19.8Z")
        facet.fillColor = ink.withAlphaComponent(0.09).cgColor
        fold.path = Self.path("M2.1 1.8L11.1 12.9")
        fold.strokeColor = ink.withAlphaComponent(0.22).cgColor
        fold.lineWidth = 0.65 * Self.scale
        shell.path = outline
        shell.fillColor = nil
        // Firmer than on the landing page, whose hairline disappears on a white app.
        shell.strokeColor = ink.withAlphaComponent(0.72).cgColor
        shell.lineWidth = 0.9 * Self.scale
        for layer in [surface, facet, fold, shell] { layer.lineJoin = .round; hover.addSublayer(layer) }
        travel.opacity = 0
        travel.addSublayer(hover)
        view.layer?.addSublayer(travel)
        return panel
    }

    /// The path for absolute M, L, C and Z commands, scaled, flipped to AppKit's upward y axis and with the tip at zero.
    private static func path(_ commands: String) -> CGPath {
        let path = CGMutablePath(), scanner = Scanner(string: commands)
        func point() -> CGPoint {
            CGPoint(x: (CGFloat(scanner.scanDouble() ?? 0) - tip.x) * scale, y: (tip.y - CGFloat(scanner.scanDouble() ?? 0)) * scale)
        }
        while let command = scanner.scanCharacter() {
            switch command {
            case "M": path.move(to: point())
            case "L": path.addLine(to: point())
            case "C": let first = point(), second = point(); path.addCurve(to: point(), control1: first, control2: second)
            default: path.closeSubpath()
            }
        }
        return path
    }
}

/// Whether the frontmost ordinary window at a global point belongs to `pid`, so the cursor never appears over another
/// app's window while the agent works behind it. The app's own menus and panels count; the system's do not.
func showsApp(_ pid: pid_t, at point: CGPoint) -> Bool {
    let windows = CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID) as? [[String: Any]] ?? []
    for window in windows {
        guard let owner = (window[kCGWindowOwnerPID as String] as? NSNumber)?.int32Value,
              owner == pid || (window[kCGWindowLayer as String] as? NSNumber)?.intValue == 0,
              ((window[kCGWindowAlpha as String] as? NSNumber)?.doubleValue ?? 1) > 0,
              let bounds = window[kCGWindowBounds as String] as? NSDictionary,
              let rect = CGRect(dictionaryRepresentation: bounds), rect.contains(point) else { continue }
        return owner == pid
    }
    return false
}
