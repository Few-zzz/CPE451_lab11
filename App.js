import React, { useState, useEffect, useRef, useCallback } from 'react';
import {
  View, Text, ScrollView, TouchableOpacity, TextInput,
  StyleSheet, StatusBar, SafeAreaView, Dimensions, Platform,
  Animated,
} from 'react-native';
import mqtt from 'mqtt';

// ─── Config ──────────────────────────────────────────────────────────────────
const DEFAULT_BROKER     = 'broker.emqx.io';
const DEFAULT_PORT       = '8083';
const DEFAULT_TOPIC_SUB  = 'sensors/wongsakon_abc123/dht22';
const DEFAULT_TOPIC_PUB  = 'control/led';

// ─── Theme ───────────────────────────────────────────────────────────────────
const C = {
  bg:      '#070c18',
  panel:   '#0f1629',
  panel2:  '#162040',
  border:  'rgba(56,189,248,0.12)',
  accent:  '#38bdf8',
  accent2: '#818cf8',
  green:   '#34d399',
  red:     '#f87171',
  amber:   '#fbbf24',
  text:    '#e2e8f0',
  muted:   '#475569',
  dimText: '#64748b',
};

const LED_OPTIONS = [
  { cmd: 'RED',   color: '#ef4444', label: 'RED'   },
  { cmd: 'GREEN', color: '#22c55e', label: 'GREEN' },
  { cmd: 'BLUE',  color: '#3b82f6', label: 'BLUE'  },
  { cmd: 'WHITE', color: '#e2e8f0', label: 'WHITE' },
  { cmd: 'OFF',   color: '#475569', label: 'OFF'   },
];

const LED_BULB_COLOR = {
  RED:   '#ef4444', GREEN: '#22c55e',
  BLUE:  '#3b82f6', WHITE: '#f1f5f9', OFF: '#1e293b',
};

// ─── Sparkline (pure RN Canvas via SVG-like drawing on View) ──────────────────
function Sparkline({ data }) {
  if (!data || data.length < 2) {
    return (
      <View style={styles.sparkEmpty}>
        <Text style={styles.sparkEmptyText}>รอข้อมูล...</Text>
      </View>
    );
  }
  const W = Dimensions.get('window').width - 64;
  const H = 72;
  const mn = Math.min(...data) - 1;
  const mx = Math.max(...data) + 1;
  const pts = data.map((v, i) => ({
    x: (i / (data.length - 1)) * W,
    y: H - ((v - mn) / (mx - mn)) * (H - 12) - 6,
  }));

  return (
    <View style={{ height: H, width: '100%', overflow: 'hidden' }}>
      {pts.slice(1).map((pt, i) => {
        const prev = pts[i];
        const dx = pt.x - prev.x;
        const dy = pt.y - prev.y;
        const len = Math.sqrt(dx * dx + dy * dy);
        const angle = Math.atan2(dy, dx) * (180 / Math.PI);
        return (
          <View
            key={i}
            style={{
              position: 'absolute',
              left: prev.x,
              top: prev.y,
              width: len,
              height: 2,
              backgroundColor: '#f87171',
              opacity: 0.85,
              transform: [{ rotate: `${angle}deg` }],
              transformOrigin: 'left center',
            }}
          />
        );
      })}
      {/* Last point dot */}
      <View style={{
        position: 'absolute',
        left: pts[pts.length - 1].x - 4,
        top:  pts[pts.length - 1].y - 4,
        width: 8, height: 8, borderRadius: 4,
        backgroundColor: '#f87171',
      }} />
      {/* Range labels */}
      <Text style={[styles.sparkLabel, { position: 'absolute', top: 0, right: 0 }]}>
        {mx.toFixed(1)}°
      </Text>
      <Text style={[styles.sparkLabel, { position: 'absolute', bottom: 0, right: 0 }]}>
        {mn.toFixed(1)}°
      </Text>
    </View>
  );
}

// ─── SensorCard ───────────────────────────────────────────────────────────────
function SensorCard({ icon, label, value, unit, accentColor, flash }) {
  const anim = useRef(new Animated.Value(1)).current;

  useEffect(() => {
    if (!flash) return;
    Animated.sequence([
      Animated.timing(anim, { toValue: 0.4, duration: 100, useNativeDriver: true }),
      Animated.timing(anim, { toValue: 1,   duration: 200, useNativeDriver: true }),
    ]).start();
  }, [flash]);

  return (
    <Animated.View style={[styles.sensorCard, { opacity: anim }]}>
      <View style={[styles.sensorAccent, { backgroundColor: accentColor }]} />
      <Text style={styles.sensorIcon}>{icon}</Text>
      <Text style={styles.sensorLabel}>{label}</Text>
      <Text style={styles.sensorValue}>
        {value ?? '--'}
        <Text style={styles.sensorUnit}> {unit}</Text>
      </Text>
    </Animated.View>
  );
}

// ─── LogRow ───────────────────────────────────────────────────────────────────
const LOG_COLORS = { pub: C.accent, sub: C.accent2, sys: C.amber, err: C.red };

function LogRow({ item }) {
  return (
    <View style={styles.logRow}>
      <Text style={styles.logTime}>{item.time} </Text>
      <Text style={[styles.logMsg, { color: LOG_COLORS[item.type] ?? C.muted }]} numberOfLines={1}>
        {item.msg}
      </Text>
    </View>
  );
}

// ─── Main App ────────────────────────────────────────────────────────────────
export default function App() {
  // MQTT config
  const [broker,     setBroker]     = useState(DEFAULT_BROKER);
  const [port,       setPort]       = useState(DEFAULT_PORT);
  const [topicSub,   setTopicSub]   = useState(DEFAULT_TOPIC_SUB);
  const [topicPub,   setTopicPub]   = useState(DEFAULT_TOPIC_PUB);
  const [showConfig, setShowConfig] = useState(false);

  // Connection
  const [status, setStatus]   = useState('disconnected'); // disconnected | connecting | connected | error
  const clientRef             = useRef(null);
  const demoRef               = useRef(null);

  // Sensor
  const [temp,        setTemp]        = useState(null);
  const [hum,         setHum]         = useState(null);
  const [heatIndex,   setHeatIndex]   = useState(null);
  const [updatedAt,   setUpdatedAt]   = useState('--:--:--');
  const [tempHistory, setTempHistory] = useState([]);
  const [flashCount,  setFlashCount]  = useState(0);

  // LED
  const [activeLED, setActiveLED] = useState('OFF');

  // Logs
  const [logs,    setLogs]    = useState([{ time: '--:--:--', msg: 'รอการเชื่อมต่อ MQTT...', type: 'sys', id: 0 }]);
  const logScrollRef          = useRef(null);

  // ── Helpers ────────────────────────────────────────────────────────────────
  const addLog = useCallback((msg, type = 'sys') => {
    const time = new Date().toTimeString().slice(0, 8);
    setLogs(prev => {
      const next = [...prev, { time, msg, type, id: Date.now() + Math.random() }];
      return next.length > 60 ? next.slice(-60) : next;
    });
  }, []);

  const handleSensorData = useCallback((raw) => {
    try {
      const d = JSON.parse(raw);
      if (d.temp      !== undefined) { setTemp(parseFloat(d.temp).toFixed(1)); }
      if (d.hum       !== undefined) { setHum(parseFloat(d.hum).toFixed(1)); }
      if (d.heatIndex !== undefined) { setHeatIndex(parseFloat(d.heatIndex).toFixed(1)); }
      if (d.temp      !== undefined) {
        setTempHistory(prev => {
          const next = [...prev, parseFloat(d.temp)];
          return next.length > 20 ? next.slice(-20) : next;
        });
      }
      setUpdatedAt(new Date().toTimeString().slice(0, 8));
      setFlashCount(n => n + 1);
    } catch (e) {
      addLog('JSON error: ' + e.message, 'err');
    }
  }, [addLog]);

  // ── MQTT connect ────────────────────────────────────────────────────────────
  const connectMQTT = useCallback(() => {
    if (clientRef.current) {
      try { clientRef.current.end(true); } catch (_) {}
      clientRef.current = null;
    }
    if (demoRef.current) { clearInterval(demoRef.current); demoRef.current = null; }

    setStatus('connecting');
    addLog(`เชื่อมต่อ ws://${broker}:${port}/mqtt`, 'sys');

    const clientId = 'rn-dashboard-' + Math.random().toString(16).slice(2, 8);
    const client = mqtt.connect(`ws://${broker}:${port}/mqtt`, {
      clientId,
      keepalive: 30,
      reconnectPeriod: 5000,
      connectTimeout: 8000,
    });

    clientRef.current = client;

    client.on('connect', () => {
      setStatus('connected');
      client.subscribe(topicSub, { qos: 0 });
      addLog(`สมัครรับ "${topicSub}"`, 'sub');
      if (showConfig) setShowConfig(false);
    });

    client.on('message', (topic, payload) => {
      const raw = payload.toString();
      addLog(`[${topic}] ${raw}`, 'pub');
      handleSensorData(raw);
    });

    client.on('error', (err) => {
      setStatus('error');
      addLog('Error: ' + err.message, 'err');
    });

    client.on('close', () => {
      setStatus('disconnected');
      addLog('การเชื่อมต่อปิด', 'err');
    });
  }, [broker, port, topicSub, addLog, handleSensorData, showConfig]);

  // ── LED publish ─────────────────────────────────────────────────────────────
  const sendLED = useCallback((cmd) => {
    setActiveLED(cmd);
    if (clientRef.current?.connected) {
      clientRef.current.publish(topicPub, cmd, { qos: 0 });
      addLog(`[LED] ส่ง "${cmd}"`, 'sub');
    } else {
      addLog('ไม่ได้เชื่อมต่อ — ไม่สามารถส่ง LED ได้', 'err');
    }
  }, [topicPub, addLog]);

  // ── Demo mode ───────────────────────────────────────────────────────────────
  useEffect(() => {
    const timer = setTimeout(() => {
      if (!clientRef.current) {
        addLog('โหมด Demo: จำลองข้อมูลเซนเซอร์', 'sys');
        setStatus('connected');
        let t = 25 + Math.random() * 5;
        let h = 55 + Math.random() * 20;
        demoRef.current = setInterval(() => {
          t += (Math.random() - 0.5) * 0.8;
          h += (Math.random() - 0.5) * 1.5;
          t = Math.max(15, Math.min(45, t));
          h = Math.max(30, Math.min(95, h));
          const hi = t + 0.33 * ((h / 100) * 6.105 * Math.exp(17.27 * t / (t + 237.3))) - 4.0;
          const raw = JSON.stringify({
            temp: t.toFixed(1),
            hum: h.toFixed(1),
            heatIndex: hi.toFixed(1),
          });
          addLog(`[DEMO] ${raw}`, 'pub');
          handleSensorData(raw);
        }, 3000);
      }
    }, 1200);
    return () => { clearTimeout(timer); if (demoRef.current) clearInterval(demoRef.current); };
  }, []);

  // ── Status badge ────────────────────────────────────────────────────────────
  const statusMeta = {
    connected:    { color: C.green,  label: 'เชื่อมต่อแล้ว' },
    connecting:   { color: C.amber,  label: 'กำลังเชื่อมต่อ...' },
    disconnected: { color: C.muted,  label: 'ไม่ได้เชื่อมต่อ' },
    error:        { color: C.red,    label: 'เชื่อมต่อล้มเหลว' },
  }[status];

  return (
    <SafeAreaView style={styles.safe}>
      <StatusBar barStyle="light-content" backgroundColor={C.bg} />

      {/* ── Header ── */}
      <View style={styles.header}>
        <View style={styles.logoRow}>
          <View style={styles.logoIcon}>
            <Text style={{ fontSize: 16 }}>🔌</Text>
          </View>
          <View>
            <Text style={styles.logoText}>IoT Dashboard</Text>
            <Text style={styles.logoSub}>ESP32 · DHT22 · MQTT</Text>
          </View>
        </View>
        <View style={[styles.badge, { borderColor: statusMeta.color + '44' }]}>
          <View style={[styles.badgeDot, { backgroundColor: statusMeta.color }]} />
          <Text style={[styles.badgeText, { color: statusMeta.color }]}>{statusMeta.label}</Text>
        </View>
      </View>

      <ScrollView
        style={styles.scroll}
        contentContainerStyle={styles.scrollContent}
        showsVerticalScrollIndicator={false}
      >

        {/* ── Config ── */}
        <Text style={styles.sectionLabel}>⚙  การตั้งค่า MQTT</Text>
        <TouchableOpacity style={styles.configToggle} onPress={() => setShowConfig(v => !v)}>
          <Text style={styles.configToggleText}>
            {showConfig ? '▲  ซ่อนการตั้งค่า' : '▼  แสดงการตั้งค่า Broker'}
          </Text>
        </TouchableOpacity>

        {showConfig && (
          <View style={styles.configPanel}>
            {[
              { label: 'Broker',    value: broker,    set: setBroker },
              { label: 'Port (WS)', value: port,      set: setPort, keyboard: 'numeric' },
              { label: 'Topic รับ', value: topicSub,  set: setTopicSub },
              { label: 'Topic LED', value: topicPub,  set: setTopicPub },
            ].map(({ label, value, set, keyboard }) => (
              <View key={label} style={styles.configRow}>
                <Text style={styles.configLabel}>{label}</Text>
                <TextInput
                  style={styles.configInput}
                  value={value}
                  onChangeText={set}
                  keyboardType={keyboard ?? 'default'}
                  autoCapitalize="none"
                  placeholderTextColor={C.muted}
                />
              </View>
            ))}
            <TouchableOpacity style={styles.connectBtn} onPress={connectMQTT}>
              <Text style={styles.connectBtnText}>เชื่อมต่อ Broker</Text>
            </TouchableOpacity>
          </View>
        )}

        {/* ── Sensor Cards ── */}
        <Text style={styles.sectionLabel}>📡  ค่าเซนเซอร์ (Real-time)</Text>
        <View style={styles.cardGrid}>
          <SensorCard icon="🌡️" label="อุณหภูมิ"      value={temp}      unit="°C" accentColor={C.red}    flash={flashCount} />
          <SensorCard icon="💧" label="ความชื้น"      value={hum}       unit="%"  accentColor={C.accent} flash={flashCount} />
          <SensorCard icon="🔥" label="ดัชนีความร้อน" value={heatIndex} unit="°C" accentColor={C.amber}  flash={flashCount} />
          <SensorCard icon="🕐" label="อัปเดตล่าสุด"  value={updatedAt} unit=""   accentColor={C.accent2} flash={flashCount} />
        </View>

        {/* ── Sparkline ── */}
        <View style={styles.chartCard}>
          <View style={styles.chartHeader}>
            <Text style={styles.chartTitle}>ประวัติอุณหภูมิ (20 จุดล่าสุด)</Text>
            {tempHistory.length >= 2 && (
              <Text style={styles.chartRange}>
                {Math.min(...tempHistory).toFixed(1)} – {Math.max(...tempHistory).toFixed(1)} °C
              </Text>
            )}
          </View>
          <Sparkline data={tempHistory} />
        </View>

        {/* ── LED Control ── */}
        <Text style={styles.sectionLabel}>💡  ควบคุม RGB LED</Text>
        <View style={styles.ledPanel}>
          <View style={styles.ledPreviewRow}>
            <View style={[
              styles.ledBulb,
              { backgroundColor: LED_BULB_COLOR[activeLED] ?? C.panel2 },
              activeLED !== 'OFF' && {
                shadowColor: LED_BULB_COLOR[activeLED],
                shadowOpacity: 0.7,
                shadowRadius: 12,
                elevation: 8,
              },
            ]} />
            <View>
              <Text style={styles.ledStateText}>LED {activeLED}</Text>
              <Text style={styles.ledStateSub}>กดปุ่มด้านล่างเพื่อควบคุม</Text>
            </View>
          </View>
          <View style={styles.ledButtons}>
            {LED_OPTIONS.map(({ cmd, color, label }) => (
              <TouchableOpacity
                key={cmd}
                style={[
                  styles.ledBtn,
                  activeLED === cmd && { borderColor: color, backgroundColor: color + '18' },
                ]}
                onPress={() => sendLED(cmd)}
                activeOpacity={0.7}
              >
                <View style={[styles.ledDot, { backgroundColor: color }]} />
                <Text style={[styles.ledBtnText, activeLED === cmd && { color }]}>{label}</Text>
              </TouchableOpacity>
            ))}
          </View>
        </View>

        {/* ── Log ── */}
        <Text style={styles.sectionLabel}>📋  บันทึกกิจกรรม</Text>
        <View style={styles.logBox}>
          <ScrollView
            ref={logScrollRef}
            onContentSizeChange={() => logScrollRef.current?.scrollToEnd({ animated: true })}
            nestedScrollEnabled
            showsVerticalScrollIndicator={false}
          >
            {logs.map(item => <LogRow key={item.id} item={item} />)}
          </ScrollView>
        </View>

      </ScrollView>
    </SafeAreaView>
  );
}

// ─── Styles ───────────────────────────────────────────────────────────────────
const styles = StyleSheet.create({
  safe: {
    flex: 1,
    backgroundColor: '#070c18',
  },

  // Header
  header: {
    flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between',
    paddingHorizontal: 16, paddingVertical: 14,
    borderBottomWidth: 1, borderBottomColor: 'rgba(56,189,248,0.12)',
    backgroundColor: '#070c18',
  },
  logoRow: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  logoIcon: {
    width: 34, height: 34, borderRadius: 8,
    backgroundColor: '#162040',
    alignItems: 'center', justifyContent: 'center',
  },
  logoText: { fontSize: 15, fontWeight: '600', color: '#e2e8f0', fontFamily: 'Outfit_600SemiBold' },
  logoSub:  { fontSize: 10, color: '#ffffff', fontFamily: 'JetBrains Mono' },
  badge: {
    flexDirection: 'row', alignItems: 'center', gap: 6,
    paddingHorizontal: 10, paddingVertical: 5,
    borderRadius: 20, borderWidth: 1,
  },
  badgeDot: { width: 7, height: 7, borderRadius: 4 },
  badgeText: { fontSize: 11, fontFamily: 'JetBrains Mono' },

  // Scroll
  scroll: { flex: 1 },
  scrollContent: { padding: 16, paddingBottom: 40 },

  // Section label
  sectionLabel: {
    fontSize: 10, letterSpacing: 1.5, color: '#ffffff',
    textTransform: 'uppercase', marginTop: 20, marginBottom: 10,
  },

  // Config
  configToggle: {
    backgroundColor: '#0f1629', borderWidth: 1, borderColor: 'rgba(56,189,248,0.12)',
    borderRadius: 10, padding: 12,
  },
  configToggleText: { fontSize: 12, color: '#f0f0f0', fontFamily: 'JetBrains Mono' },
  configPanel: {
    backgroundColor: '#0f1629', borderWidth: 1, borderColor: 'rgba(56,189,248,0.12)',
    borderRadius: 14, padding: 14, marginTop: 8,
  },
  configRow: { flexDirection: 'row', alignItems: 'center', marginBottom: 10 },
  configLabel: { fontSize: 11, color: '#ffffff', width: 80 },
  configInput: {
    flex: 1, backgroundColor: '#162040', borderWidth: 1,
    borderColor: 'rgba(56,189,248,0.12)', borderRadius: 8,
    paddingHorizontal: 10, paddingVertical: 7,
    color: '#e2e8f0', fontSize: 12, fontFamily: 'JetBrains Mono',
  },
  connectBtn: {
    backgroundColor: '#38bdf8', borderRadius: 10,
    paddingVertical: 11, alignItems: 'center', marginTop: 4,
  },
  connectBtnText: { color: '#fcfcfc', fontWeight: '700', fontSize: 13 },

  // Sensor cards
  cardGrid: { flexDirection: 'row', flexWrap: 'wrap', gap: 10 },
  sensorCard: {
    width: '47.5%',
    backgroundColor: '#0f1629', borderWidth: 1, borderColor: 'rgba(56,189,248,0.12)',
    borderRadius: 14, padding: 14, overflow: 'hidden',
  },
  sensorAccent: { position: 'absolute', top: 0, left: 0, right: 0, height: 2 },
  sensorIcon:   { fontSize: 20, marginBottom: 8 },
  sensorLabel:  { fontSize: 11, color: '#ffffff', marginBottom: 4 },
  sensorValue:  { fontSize: 26, fontWeight: '700', color: '#e2e8f0', fontFamily: 'JetBrains Mono' },
  sensorUnit:   { fontSize: 13, fontWeight: '400', color: '#ffffff' },

  // Chart
  chartCard: {
    backgroundColor: '#0f1629', borderWidth: 1, borderColor: 'rgba(56,189,248,0.12)',
    borderRadius: 14, padding: 14, marginTop: 10,
  },
  chartHeader: {
    flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 12,
  },
  chartTitle: { fontSize: 12, color: '#e2e8f0', fontWeight: '500' },
  chartRange: { fontSize: 11, color: '#ffffff', fontFamily: 'JetBrains Mono' },
  sparkEmpty: { height: 72, alignItems: 'center', justifyContent: 'center' },
  sparkEmptyText: { fontSize: 12, color: '#ffffff' },
  sparkLabel: { fontSize: 10, color: '#475569', fontFamily: 'JetBrains Mono' },

  // LED
  ledPanel: {
    backgroundColor: '#0f1629', borderWidth: 1, borderColor: 'rgba(56,189,248,0.12)',
    borderRadius: 14, padding: 14,
  },
  ledPreviewRow: { flexDirection: 'row', alignItems: 'center', gap: 14, marginBottom: 16 },
  ledBulb: { width: 44, height: 44, borderRadius: 22, backgroundColor: '#1e293b' },
  ledStateText: { fontSize: 14, fontWeight: '600', color: '#e2e8f0' },
  ledStateSub:  { fontSize: 11, color: '#475569', marginTop: 2 },
  ledButtons: { flexDirection: 'row', gap: 8 },
  ledBtn: {
    flex: 1, paddingVertical: 10, borderRadius: 10,
    borderWidth: 1.5, borderColor: 'rgba(255,255,255,0.1)',
    backgroundColor: '#162040', alignItems: 'center', gap: 4,
  },
  ledDot: { width: 10, height: 10, borderRadius: 5 },
  ledBtnText: { fontSize: 9, color: '#475569', fontFamily: 'JetBrains Mono' },

  // Log
  logBox: {
    backgroundColor: '#0f1629', borderWidth: 1, borderColor: 'rgba(56,189,248,0.12)',
    borderRadius: 14, padding: 12, height: 140,
  },
  logRow: { flexDirection: 'row', paddingVertical: 3 },
  logTime: { fontSize: 10, color: '#475569', fontFamily: 'JetBrains Mono' },
  logMsg:  { fontSize: 10, flex: 1, fontFamily: 'JetBrains Mono' },
});
