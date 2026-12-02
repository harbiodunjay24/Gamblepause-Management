import { getAdminAuthInstance, getAdminFirestoreInstance } from '../_utils/firebaseAdmin';
import { verifyCallerAccess } from '../_utils/verifyAuth';
import { applyApiHeaders } from '../_utils/cors';

export default async function handler(req: any, res: any) {
  if (applyApiHeaders(req, res, 'POST, OPTIONS')) {
    return;
  }

  if (req.method !== 'POST') {
    return res.status(405).json({ success: false, error: 'Method not allowed' });
  }

  // Strictly require verified Firebase ID token from caller
  const authHeader = req.headers.authorization || '';
  if (!authHeader.startsWith('Bearer ')) {
    return res.status(401).json({ success: false, error: 'Unauthorized: Missing Bearer token' });
  }

  const idToken = authHeader.replace('Bearer ', '').trim();
  let callerEmail = '';
  let isSuperAdmin = false;

  try {
    const caller = await verifyCallerAccess(idToken, getAdminAuthInstance(), getAdminFirestoreInstance());
    callerEmail = caller.email;
    isSuperAdmin = caller.isSuperAdmin;
  } catch (tokenErr: any) {
    console.warn('[Remove Duplicate Staff API] Token verification failed:', tokenErr?.message || tokenErr);
    return res.status(401).json({ success: false, error: 'Invalid or expired authentication token.' });
  }

  if (!isSuperAdmin) {
    return res.status(403).json({ success: false, error: 'Forbidden: Active Super Admin privileges required.' });
  }

  const { duplicateStaffId, canonicalStaffId } = req.body || {};

  if (!duplicateStaffId || !canonicalStaffId) {
    return res.status(400).json({ success: false, error: 'Both duplicateStaffId and canonicalStaffId are required.' });
  }

  if (duplicateStaffId === canonicalStaffId) {
    return res.status(400).json({ success: false, error: 'Duplicate staff ID cannot be identical to canonical staff ID.' });
  }

  // Safety pre-flight: ensure duplicate is not a Super Admin account
  const db = getAdminFirestoreInstance();
  let duplicateStaffData: any = null;
  let canonicalStaffData: any = null;

  if (db) {
    try {
      const dupDoc = await db.collection('staff').doc(duplicateStaffId).get();
      if (dupDoc.exists) {
        duplicateStaffData = dupDoc.data();
      }
      const canDoc = await db.collection('staff').doc(canonicalStaffId).get();
      if (canDoc.exists) {
        canonicalStaffData = canDoc.data();
      }
    } catch (e: any) {
      console.warn('[Remove Duplicate Staff API] Firestore read warning:', e?.message || e);
    }
  }

  if (duplicateStaffData && duplicateStaffData.role === 'Super Admin') {
    return res.status(400).json({ success: false, error: 'Safety Guard: Cannot delete a Super Admin profile as a duplicate.' });
  }

  // Guard: Never delete canonical Auth account
  const canonicalAuthUid = canonicalStaffData?.authUid;
  const duplicateAuthUid = duplicateStaffData?.authUid;

  // Reconcile references in Firestore:
  let clientsReconciled = 0;
  let notesReconciled = 0;
  let notifsReconciled = 0;

  if (db) {
    try {
      // 1. Clients assigned to duplicate -> reassign to canonical (preserving canonical authUid linkage)
      const clientsSnap = await db.collection('clients').where('assignedCounsellorId', '==', duplicateStaffId).get();
      for (const cDoc of clientsSnap.docs) {
        await cDoc.ref.update({
          assignedCounsellorId: canonicalStaffId,
          ...(canonicalAuthUid ? { assignedCounsellorAuthUid: canonicalAuthUid } : {}),
          assignedCounsellorName: canonicalStaffData?.name || 'Canonical Counsellor',
          assignedCounsellorPhone: canonicalStaffData?.phone || '',
          assignedCounsellorWhatsApp: canonicalStaffData?.whatsappNumber || '',
        });
        clientsReconciled++;
      }

      // 2. Case notes authored by duplicate -> update authorId to canonical
      const notesSnap = await db.collection('caseNotes').where('authorId', '==', duplicateStaffId).get();
      for (const nDoc of notesSnap.docs) {
        await nDoc.ref.update({
          authorId: canonicalAuthUid || canonicalStaffId,
          authorName: canonicalStaffData?.name || nDoc.data()?.authorName,
        });
        notesReconciled++;
      }

      // 3. Notifications
      const notifsSnap = await db.collection('notifications').where('counsellorId', '==', duplicateStaffId).get();
      for (const notifDoc of notifsSnap.docs) {
        await notifDoc.ref.update({
          counsellorId: canonicalStaffId,
          ...(canonicalAuthUid ? { counsellorAuthUid: canonicalAuthUid } : {}),
          recipientUserId: canonicalAuthUid || canonicalStaffId,
        });
        notifsReconciled++;
      }

      // 4. Delete duplicate staff document
      await db.collection('staff').doc(duplicateStaffId).delete();

      // 5. If duplicate had an orphan user document with its own ID (and not canonicalAuthUid), delete it
      if (duplicateStaffId !== canonicalAuthUid) {
        const dupUserDoc = await db.collection('users').doc(duplicateStaffId).get();
        if (dupUserDoc.exists) {
          await dupUserDoc.ref.delete();
        }
      }

      // 6. If duplicate had a distinct authUid that is NOT canonicalAuthUid, check whether it is a real separate Auth account
      if (duplicateAuthUid && duplicateAuthUid !== canonicalAuthUid && duplicateAuthUid !== duplicateStaffId) {
        try {
          const adminAuth = getAdminAuthInstance();
          const fbUser = await adminAuth.getUser(duplicateAuthUid).catch(() => null);
          if (fbUser && fbUser.email === duplicateStaffData?.email) {
            await adminAuth.deleteUser(duplicateAuthUid);
            console.log(`[Remove Duplicate Staff API] Removed redundant Auth user ${duplicateAuthUid}`);
          }
        } catch (authErr) {
          console.warn('[Remove Duplicate Staff API] Notice on Auth cleanup:', authErr);
        }
      }

      // 7. Recalculate canonical counsellor's caseload
      const remainingClientsSnap = await db.collection('clients').where('assignedCounsellorId', '==', canonicalStaffId).get();
      await db.collection('staff').doc(canonicalStaffId).update({
        assignedClientsCount: remainingClientsSnap.size,
      });

      // 8. Record audit log
      await db.collection('auditLogs').add({
        action: 'RESOLVE_DUPLICATE_STAFF',
        targetType: 'Staff',
        targetId: duplicateStaffId,
        details: `Super Admin "${callerEmail || 'Admin'}" removed duplicate staff record "${duplicateStaffId}" (${duplicateStaffData?.name || 'Staff'}). Canonical record "${canonicalStaffId}" (${canonicalStaffData?.name || 'Staff'}, Auth: ${canonicalAuthUid || 'none'}) retained. Clients reconciled: ${clientsReconciled}, Notes reconciled: ${notesReconciled}.`,
        timestamp: new Date().toISOString(),
      });
    } catch (err: any) {
      console.error('[Remove Duplicate Staff API] Error performing database cleanup:', err);
      return res.status(500).json({ success: false, error: `Failed to remove duplicate in Firestore: ${err?.message || err}` });
    }
  }

  return res.status(200).json({
    success: true,
    retainedStaffId: canonicalStaffId,
    removedStaffId: duplicateStaffId,
    canonicalName: canonicalStaffData?.name,
    clientsReconciled,
    notesReconciled,
    notifsReconciled,
    message: `Accidental duplicate staff record "${duplicateStaffId}" was safely removed. Canonical counsellor "${canonicalStaffData?.name || canonicalStaffId}" retained.`,
  });
}
