import React, { useState, useEffect } from 'react';
import {
  Bell,
  Mail,
  Smartphone,
  MessageSquare,
  Send,
  CheckCircle2,
  Clock,
  Settings,
  AlertTriangle,
  RefreshCw,
  ExternalLink,
} from 'lucide-react';
import { dataService } from '../../services/dataService';
import { NotificationService } from '../../services/notificationService';
import { NotificationItem } from '../../types';

export const NotificationCenter: React.FC = () => {
  const [notifications, setNotifications] = useState<NotificationItem[]>(dataService.getNotifications());
  const [notifStatus, setNotifStatus] = useState(dataService.getNotificationsStatus());
  const [selectedChannel, setSelectedChannel] = useState<'All' | 'SMS' | 'Email' | 'WhatsApp'>('All');
  const [testRecipient, setTestRecipient] = useState('');
  const [testChannel, setTestChannel] = useState<'SMS' | 'Email'>('SMS');
  const [testSentNotice, setTestSentNotice] = useState<string | null>(null);

  useEffect(() => {
    dataService.ensureNotificationsLoaded();
    const unsub = dataService.subscribe(() => {
      setNotifications(dataService.getNotifications());
      setNotifStatus(dataService.getNotificationsStatus());
    });
    return unsub;
  }, []);

  // Counsellor Email Serverless API diagnostic test state
  const [customSmtpRecipient, setCustomSmtpRecipient] = useState('');
  const [isTestingEmail, setIsTestingEmail] = useState(false);
  const [emailDiagnosticResult, setEmailDiagnosticResult] = useState<{
    success: boolean;
    stage?: string;
    message?: string;
    error?: string;
    httpStatus?: number;
    recipient?: string;
    messageId?: string;
  } | null>(null);

  const refreshLogs = () => {
    setNotifications(dataService.getNotifications());
  };

  const handleTestCounsellorEmail = async () => {
    setIsTestingEmail(true);
    setEmailDiagnosticResult(null);
    try {
      const res = await dataService.testCounsellorEmailTransport(customSmtpRecipient.trim() || undefined);
      setEmailDiagnosticResult(res);
      if (res.success) {
        refreshLogs();
      }
    } catch (e: any) {
      setEmailDiagnosticResult({ success: false, error: e?.message || 'Error executing diagnostic' });
    } finally {
      setIsTestingEmail(false);
    }
  };

  const handleRunManualScan = async () => {
    const res = await NotificationService.runAutomatedChecks();
    refreshLogs();
    setTestSentNotice(`Automated check executed: ${res.remindersSent} communications queued, ${res.overdueCount} clients updated.`);
    setTimeout(() => setTestSentNotice(null), 5000);
  };

  const handleSendTest = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!testRecipient.trim()) return;

    let smsStatus = 'Sent';
    if (testChannel === 'SMS') {
      const termiiRes = await NotificationService.termiiProvider.sendSms({
        to: testRecipient.trim(),
        sms: `GamblePause Test: Your scheduled check-in is ready. Complete confidentially: https://gamblepause.org/?view=client-assessment. Toll-free: 0800-PAUSE`,
        from: 'GamblePause',
      });
      smsStatus = termiiRes.status === 'failed' ? 'Failed' : 'Sent';
    } else if (testChannel === 'Email') {
      const emailRes = await dataService.testCounsellorEmailTransport(testRecipient.trim());
      smsStatus = emailRes.success ? 'Sent' : 'Failed';
      if (!emailRes.success) {
        setTestSentNotice(`SMTP Email test result: ${emailRes.error || 'Check SMTP configuration'}`);
      }
    }

    const dummyNotification: NotificationItem = {
      id: `notif-test-${Date.now()}`,
      clientId: 'GP-TEST',
      clientName: 'Test Recipient',
      channel: testChannel,
      triggerType: 'Assessment Due',
      recipientTarget: testRecipient.trim(),
      recipient: testRecipient.trim(),
      subject: 'GamblePause: Your Scheduled Check-in is Ready',
      messageBody: `Hello! Your next GamblePause check-in is ready. Please take 2 minutes to complete your assessment confidentially here: https://gamblepause.org/?view=client-assessment&clientKey=sample-test-key. We are rooting for you!`,
      scheduledFor: new Date().toISOString(),
      sentAt: new Date().toISOString(),
      status: smsStatus as any,
    };

    dataService.queueNotification(dummyNotification);
    refreshLogs();
    setTestSentNotice(`Test ${testChannel} successfully triggered to ${testRecipient.trim()}!`);
    setTimeout(() => setTestSentNotice(null), 4000);
    setTestRecipient('');
  };

  const filteredLogs = notifications.filter((n) => {
    if (selectedChannel !== 'All' && n.channel !== selectedChannel) return false;
    return true;
  });

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="bg-white rounded-2xl p-5 sm:p-6 border border-gray-200 shadow-sm flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="text-xl sm:text-2xl font-extrabold text-gray-950 tracking-tight">
            Communications & Reminder Engine
          </h1>
          <p className="text-xs text-gray-500 mt-0.5">
            Automated delivery dispatch for Nigerian SMS (Termii), Email (SendGrid), and WhatsApp.
          </p>
        </div>

        <button
          onClick={handleRunManualScan}
          id="manual-notif-scan-btn"
          className="inline-flex items-center gap-2 text-xs font-bold text-white bg-red-600 hover:bg-red-700 px-4 py-2.5 rounded-xl shadow-md shadow-red-500/20 transition-all cursor-pointer"
        >
          <RefreshCw className="w-3.5 h-3.5" />
          <span>Execute Automated Schedule Now</span>
        </button>
      </div>

      {testSentNotice && (
        <div className="p-3.5 bg-emerald-50 border border-emerald-200 text-emerald-800 rounded-xl text-xs flex items-center gap-2 animate-fade-in">
          <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
          <span>{testSentNotice}</span>
        </div>
      )}

      {/* Gateway Status Cards */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        {/* Counsellor Email API (Vercel Serverless) */}
        <div className="p-4 rounded-2xl bg-white border border-gray-200 shadow-sm space-y-3 flex flex-col justify-between">
          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <Mail className="w-4 h-4 text-purple-600" />
                <span className="text-xs font-bold text-gray-900">Counsellor Email (Vercel API)</span>
              </div>
              <span className={`text-[10px] font-bold px-2 py-0.5 rounded-full border ${
                emailDiagnosticResult?.success
                  ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
                  : 'bg-purple-50 text-purple-700 border-purple-200'
              }`}>
                {emailDiagnosticResult?.success ? 'SMTP Verified' : 'Vercel Serverless'}
              </span>
            </div>
            <p className="text-xs text-gray-500">
              Dispatches real caseload assignment & reassignment notifications to counsellors via SMTP.
            </p>
          </div>

          <div className="pt-1 space-y-2.5">
            <div>
              <label className="block text-[10px] font-bold text-gray-600 uppercase tracking-wider mb-1">
                Test Recipient (Optional)
              </label>
              <input
                type="email"
                value={customSmtpRecipient}
                onChange={(e) => setCustomSmtpRecipient(e.target.value)}
                placeholder="Defaults to Super Admin"
                className="w-full px-2.5 py-1.5 text-xs rounded-lg border border-gray-200 bg-gray-50 focus:bg-white focus:outline-none focus:ring-1 focus:ring-purple-500"
              />
            </div>

            <button
              type="button"
              onClick={handleTestCounsellorEmail}
              disabled={isTestingEmail}
              className="w-full inline-flex items-center justify-center gap-1.5 text-xs font-bold text-white bg-purple-600 hover:bg-purple-700 disabled:opacity-60 px-3 py-2 rounded-xl shadow-sm transition-all cursor-pointer"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${isTestingEmail ? 'animate-spin' : ''}`} />
              <span>{isTestingEmail ? 'Sending SMTP Test...' : 'Test Counsellor Email API'}</span>
            </button>

            {isTestingEmail && (
              <div className="p-2.5 rounded-xl text-[11px] border bg-purple-50 border-purple-200 text-purple-900 space-y-1 animate-pulse font-mono">
                <div className="font-bold flex items-center gap-1 text-purple-800">
                  <RefreshCw className="w-3 h-3 animate-spin" />
                  <span>SMTP Test</span>
                </div>
                <div><strong>Status:</strong> Sending...</div>
                <div className="text-[10px] text-purple-600">Connecting to SMTP host and dispatching verification message...</div>
              </div>
            )}

            {!isTestingEmail && emailDiagnosticResult && (
              <div className={`p-2.5 rounded-xl text-[11px] border font-mono space-y-1.5 ${
                emailDiagnosticResult.success
                  ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
                  : 'bg-red-50 border-red-200 text-red-950'
              }`}>
                <div className="font-bold flex items-center justify-between pb-1 border-b border-current/10">
                  <span className="flex items-center gap-1.5">
                    {emailDiagnosticResult.success ? (
                      <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
                    ) : (
                      <AlertTriangle className="w-3.5 h-3.5 text-red-600 shrink-0" />
                    )}
                    SMTP Test
                  </span>
                  <span className={`text-[10px] font-bold px-1.5 py-0.5 rounded ${
                    emailDiagnosticResult.success
                      ? 'bg-emerald-100 text-emerald-800'
                      : 'bg-red-100 text-red-800'
                  }`}>
                    {emailDiagnosticResult.success
                      ? 'HTTP 200'
                      : (emailDiagnosticResult.httpStatus && emailDiagnosticResult.httpStatus !== 200
                          ? `HTTP ${emailDiagnosticResult.httpStatus}`
                          : 'HTTP 500')}
                  </span>
                </div>
                <div>
                  <strong>Status:</strong>{' '}
                  <span className={emailDiagnosticResult.success ? 'text-emerald-700 font-bold' : 'text-red-700 font-bold'}>
                    {emailDiagnosticResult.success ? 'Sent' : 'Failed'}
                  </span>
                </div>
                <div>
                  <strong>{emailDiagnosticResult.success ? 'Result:' : 'Reason:'}</strong>{' '}
                  <span>{emailDiagnosticResult.success ? (emailDiagnosticResult.message || 'Email sent successfully (accepted by SMTP transport)') : (emailDiagnosticResult.error || 'SMTP delivery failed')}</span>
                </div>
                {emailDiagnosticResult.recipient && (
                  <div><strong>Recipient:</strong> <span className="font-semibold text-gray-800">{emailDiagnosticResult.recipient}</span></div>
                )}
                {emailDiagnosticResult.messageId && (
                  <div className="truncate text-[10px] text-gray-500">
                    <strong>Message ID:</strong> {emailDiagnosticResult.messageId}
                  </div>
                )}
              </div>
            )}
          </div>
        </div>

        {/* Termii SMS */}
        <div className="p-4 rounded-2xl bg-white border border-gray-200 shadow-sm space-y-2">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2">
              <Smartphone className="w-4 h-4 text-red-600" />
              <span className="text-xs font-bold text-gray-900">Termii SMS (Nigeria)</span>
            </div>
            <span className="text-[10px] font-bold bg-emerald-50 text-emerald-700 border border-emerald-200 px-2 py-0.5 rounded-full">
              Connected
            </span>
          </div>
          <p className="text-xs text-gray-500">
            Delivers low-latency SMS to MTN, Airtel, Glo, and 9mobile phone numbers with Sender ID "GamblePause".
          </p>
          <div className="text-[10px] text-gray-400 pt-1">
            Sender ID: <span className="font-mono text-gray-700">GAMBLEPAUSE</span>
          </div>
        </div>

        {/* Email Gateway */}
        <div className="p-4 rounded-2xl bg-white border border-gray-200 shadow-sm space-y-2">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2">
              <Mail className="w-4 h-4 text-blue-600" />
              <span className="text-xs font-bold text-gray-900">SendGrid / Secure SMTP</span>
            </div>
            <span className="text-[10px] font-bold bg-emerald-50 text-emerald-700 border border-emerald-200 px-2 py-0.5 rounded-full">
              Connected
            </span>
          </div>
          <p className="text-xs text-gray-500">
            Sends personalized emails containing 1-click tokenized assessment links and encouragement.
          </p>
          <div className="text-[10px] text-gray-400 pt-1">
            From: <span className="font-mono text-gray-700">support@gamblepause.org</span>
          </div>
        </div>

        {/* WhatsApp Gateway */}
        <div className="p-4 rounded-2xl bg-white border border-gray-200 shadow-sm space-y-2">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2">
              <MessageSquare className="w-4 h-4 text-emerald-600" />
              <span className="text-xs font-bold text-gray-900">WhatsApp Business API</span>
            </div>
            <span className="text-[10px] font-bold bg-blue-50 text-blue-700 border border-blue-200 px-2 py-0.5 rounded-full">
              Optional / Ready
            </span>
          </div>
          <p className="text-xs text-gray-500">
            Automated WhatsApp notification templates for clients who prefer WhatsApp touchpoints.
          </p>
          <div className="text-[10px] text-gray-400 pt-1">
            High response rate channel in Nigeria
          </div>
        </div>
      </div>

      {/* Test Dispatch & Templates */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        {/* Test Dispatch Card */}
        <div className="bg-white rounded-2xl p-6 border border-gray-200 shadow-sm space-y-4">
          <h2 className="text-sm font-bold text-gray-900 flex items-center gap-2">
            <Send className="w-4 h-4 text-red-600" />
            <span>Simulate / Send Test Dispatch</span>
          </h2>
          <p className="text-xs text-gray-500">
            Send a sample assessment notification to verify gateway routing and delivery.
          </p>

          <form onSubmit={handleSendTest} className="space-y-3 pt-1">
            <div>
              <label className="block text-xs font-bold text-gray-700 mb-1">Channel</label>
              <div className="grid grid-cols-2 gap-2">
                {(['SMS', 'Email'] as const).map((ch) => (
                  <button
                    type="button"
                    key={ch}
                    onClick={() => setTestChannel(ch)}
                    className={`py-2 px-3 rounded-xl border text-xs font-bold transition-all ${
                      testChannel === ch
                        ? 'border-red-600 bg-red-50 text-red-700'
                        : 'border-gray-200 bg-gray-50 text-gray-700'
                    }`}
                  >
                    {ch}
                  </button>
                ))}
              </div>
            </div>

            <div>
              <label className="block text-xs font-bold text-gray-700 mb-1">
                {testChannel === 'SMS' ? 'Nigerian Phone Number (+234...)' : 'Recipient Email Address'}
              </label>
              <input
                type={testChannel === 'SMS' ? 'tel' : 'email'}
                required
                value={testRecipient}
                onChange={(e) => setTestRecipient(e.target.value)}
                placeholder={testChannel === 'SMS' ? '08031234567' : 'counsellor@gamblepause.org'}
                className="w-full p-2.5 rounded-xl border border-gray-200 bg-gray-50 text-xs focus:bg-white focus:outline-none focus:ring-2 focus:ring-red-500 font-medium"
              />
            </div>

            <button
              type="submit"
              className="w-full py-2.5 px-4 rounded-xl bg-gray-900 hover:bg-gray-800 text-white font-bold text-xs transition-all cursor-pointer"
            >
              Trigger Test Notification
            </button>
          </form>

          <div className="p-3 rounded-xl bg-gray-50 border border-gray-100 text-[11px] text-gray-500 leading-relaxed">
            All outgoing messages comply with GamblePause anti-stigma privacy guidelines. No medical diagnostic labels are used in SMS sender previews.
          </div>
        </div>

        {/* Live Notification Activity Logs */}
        <div className="bg-white rounded-2xl border border-gray-200 shadow-sm overflow-hidden lg:col-span-2 flex flex-col justify-between">
          <div className="p-4 sm:p-5 border-b border-gray-100 flex items-center justify-between">
            <div>
              <h2 className="text-sm font-bold text-gray-900">Live Delivery Dispatch Feed</h2>
              <p className="text-xs text-gray-500">History of automated and counsellor-triggered dispatches</p>
            </div>

            <div className="flex items-center gap-1 text-xs">
              {(['All', 'SMS', 'Email'] as const).map((ch) => (
                <button
                  key={ch}
                  onClick={() => setSelectedChannel(ch)}
                  className={`px-2.5 py-1 rounded-lg font-bold transition-all ${
                    selectedChannel === ch
                      ? 'bg-red-600 text-white'
                      : 'bg-gray-100 text-gray-600 hover:bg-gray-200'
                  }`}
                >
                  {ch}
                </button>
              ))}
            </div>
          </div>

          <div className="divide-y divide-gray-100 max-h-[460px] overflow-y-auto">
            {notifStatus === 'loading' && filteredLogs.length === 0 ? (
              <div className="py-16 text-center text-xs text-gray-500 space-y-2">
                <div className="animate-spin rounded-full h-6 w-6 border-b-2 border-red-600 mx-auto" />
                <p>Loading notification delivery logs...</p>
              </div>
            ) : notifStatus === 'error' && filteredLogs.length === 0 ? (
              <div className="py-16 text-center text-xs text-red-700 space-y-2">
                <p>Unable to load notification logs from Cloud Firestore.</p>
                <button
                  type="button"
                  onClick={() => dataService.ensureNotificationsLoaded(true)}
                  className="px-3 py-1.5 rounded-lg bg-red-600 text-white font-bold cursor-pointer"
                >
                  Retry
                </button>
              </div>
            ) : filteredLogs.length === 0 ? (
              <div className="py-16 text-center text-xs text-gray-400">
                No notification activity found for this channel.
              </div>
            ) : (
              filteredLogs.map((log) => (
                <div key={log.id} className="p-4 hover:bg-gray-50/60 transition-colors space-y-1.5 text-xs">
                  <div className="flex items-center justify-between">
                    <div className="flex items-center gap-2">
                      <span className="font-bold text-gray-950">{log.clientName}</span>
                      <span className="text-[10px] font-mono text-gray-500">({log.clientId})</span>
                      <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-gray-100 text-gray-700">
                        {log.channel}
                      </span>
                    </div>

                    <div className="flex items-center gap-2 text-[11px] text-gray-400">
                      <span>
                        {new Date(log.scheduledFor).toLocaleDateString('en-GB', {
                          day: 'numeric',
                          month: 'short',
                          hour: '2-digit',
                          minute: '2-digit',
                        })}
                      </span>
                      {log.emailStatus && (
                        <span className={`font-bold px-2 py-0.5 rounded border text-[10px] ${
                          log.emailStatus === 'sent'
                            ? 'text-emerald-700 bg-emerald-50 border-emerald-200'
                            : log.emailStatus === 'failed'
                            ? 'text-red-700 bg-red-50 border-red-200'
                            : 'text-amber-700 bg-amber-50 border-amber-200'
                        }`}>
                          Email: {log.emailStatus}
                        </span>
                      )}
                      <span className="font-bold text-emerald-700 bg-emerald-50 px-2 py-0.5 rounded border border-emerald-200 text-[10px]">
                        {log.status}
                      </span>
                    </div>
                  </div>

                  <p className="font-semibold text-gray-800">{log.subject || log.triggerType}</p>
                  <p className="text-[11px] text-gray-600 bg-gray-50 p-2 rounded-lg border border-gray-100 font-mono">
                    {log.messageBody}
                  </p>
                </div>
              ))
            )}
          </div>

          <div className="p-3 bg-gray-50 border-t border-gray-100 text-[11px] text-gray-400 flex items-center justify-between">
            <span>Automated cron interval: Every 6 hours</span>
            <span>Total Dispatches: {notifications.length}</span>
          </div>
        </div>
      </div>
    </div>
  );
};
