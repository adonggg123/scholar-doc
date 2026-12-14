import 'dart:io' show File;
import 'package:flutter/foundation.dart' show kIsWeb;
import 'package:flutter/material.dart';
import '../../theme/app_theme.dart';
import '../../theme/theme_provider.dart';
import 'package:lucide_icons_flutter/lucide_icons.dart';
import '../../services/auth_service.dart';
import '../../services/audit_service.dart';
import '../../services/storage_service.dart';
import '../../services/notification_service.dart';
import '../../services/image_quality_service.dart';
import 'package:image_picker/image_picker.dart';
import 'package:file_picker/file_picker.dart';
import 'package:flutter/services.dart';
import 'package:url_launcher/url_launcher.dart';
import 'id_capture_screen.dart';
import '../../services/academic_term_service.dart';
import '../../services/document_ai_service.dart';
import '../../services/cor_validation_service.dart';
import 'document_crop_screen.dart';

class UploadWorkflowScreen extends StatefulWidget {
  const UploadWorkflowScreen({super.key});

  @override
  State<UploadWorkflowScreen> createState() => _UploadWorkflowScreenState();
}

class _UploadWorkflowScreenState extends State<UploadWorkflowScreen> {
  int _currentStep = 0;

  bool _isUploading = false;
  final AuthService _authService = AuthService();
  final AuditService _auditService = AuditService();
  final StorageService _storageService = StorageService();
  final TextEditingController _saController = TextEditingController();
  final _formKey = GlobalKey<FormState>();

  String _studentFullName = '';
  String _studentBirthdate = '';

  // ID Validation metadata
  bool? _frontNameMatches;
  String? _frontExtractedName;
  String? _backBirthdate;
  bool? _backBirthdateMatches;

  // ATM Proof Validation metadata
  bool? _atmProofNameMatches;
  bool? _atmProofSaMatches;
  String? _atmExtractedName;
  String? _atmExtractedSaNumber;

  String? _submissionPdfUrl;
  String? _pdfFeedback;
  String? _pdfFileName;

  // ATM Card / Proof State
  String? _atmCardUrl;
  String? _atmCardFeedback;
  String? _atmCardFileName;
  Uint8List? _atmProofBytes;
  bool _atmProofIsPdf = false;

  // Deposit Slip State
  String? _depositSlipUrl;
  String? _depositSlipFeedback;
  String? _depositSlipFileName;
  Uint8List? _depositSlipBytes;
  bool _depositSlipIsPdf = false;

  final ImagePicker _imagePicker = ImagePicker();

  String? _idFrontUrl;
  String? _idBackUrl;

  String? _stickerAcademicYear;
  String? _stickerSemester;
  bool? _stickerValidated;
  bool? _stickerOverriddenForAdmin;
  AcademicTerm _activeTerm = AcademicTermService.currentTerm;

  // Certificate of Registration (COR) State — PDF only, uploaded after the School ID scan
  String? _corUrl;
  String? _corFileName;
  String? _corFeedback;
  bool? _corValidated;
  bool? _corNameMatches;
  bool? _corYearMatches;
  bool? _corSemesterMatches;
  String? _corExtractedName;
  String? _corAcademicYear;
  String? _corSemester;
  String? _corEngine;

  bool get _idScanCompleted =>
      _submissionPdfUrl != null &&
      _frontNameMatches != false &&
      _stickerValidated != false &&
      _backBirthdateMatches != false;

  @override
  void initState() {
    super.initState();
    AcademicTermService.currentTermNotifier.addListener(_onActiveTermChanged);
    AcademicTermService.startRealtimeSync();
    AcademicTermService.syncActiveTerm().then((term) {
      if (mounted) {
        setState(() {
          _activeTerm = term;
        });
      }
    });
    _loadSA();
  }

  void _onActiveTermChanged() {
    if (!mounted) return;
    final nextTerm = AcademicTermService.currentTerm;
    setState(() {
      _activeTerm = nextTerm;
      if (_submissionPdfUrl != null &&
          _stickerValidated == true &&
          !_isStickerMatchingActiveTerm(nextTerm)) {
        _stickerValidated = false;
        _pdfFeedback =
            'Active period updated to ${nextTerm.displayString}. Please re-scan your Back ID sticker.';
      }
    });
  }

  bool _isStickerMatchingActiveTerm(AcademicTerm activeTerm) {
    if (_stickerAcademicYear == null ||
        _stickerAcademicYear!.trim().isEmpty ||
        _stickerSemester == null ||
        _stickerSemester!.trim().isEmpty) {
      return false;
    }
    return AcademicTermService.isYearMatching(
          _stickerAcademicYear!,
          activeTerm.academicYear,
        ) &&
        AcademicTermService.isSemesterMatching(
          _stickerSemester!,
          activeTerm.semester,
        );
  }

  Future<void> _loadSA() async {
    final uid = _authService.currentUser?.id;
    if (uid != null) {
      final doc = await _authService.getStudentProfile(uid);
      if (doc != null) {
        final data = doc;
        final docs = (data['documents'] is Map) ? data['documents'] : {};
        setState(() {
          _studentFullName = (data['fullName'] ?? data['full_name'] ?? '').toString().trim();
          _studentBirthdate = (data['birthdate'] ?? data['date_of_birth'] ?? '').toString().trim();

          final saCandidates = [
            docs['saNumber'],
            docs['sa_number'],
            docs['atmExtractedSaNumber'],
            data['saNumber'],
            data['sa_number'],
          ];
          String resolvedSa = '';
          for (final cand in saCandidates) {
            if (cand != null) {
              final s = cand.toString().trim();
              if (s.isNotEmpty && s.toUpperCase() != 'N/A' && s.toLowerCase() != 'null') {
                resolvedSa = s;
                break;
              }
            }
          }
          _saController.text = resolvedSa;

          final existingAtm = data['atmCardUrl'] ?? data['atm_card_url'] ?? docs['atmCardUrl'] ?? docs['atm_card_url'];
          if (existingAtm != null && existingAtm.toString().isNotEmpty) {
            _atmCardUrl = existingAtm.toString();
            _atmCardFileName = (data['atmCardFileName'] ?? data['atm_card_file_name'] ?? docs['atmCardFileName'] ?? docs['atm_card_file_name'] ?? 'ATM_Proof.jpg').toString();
            _atmCardFeedback = "✅ ATM Proof Ready";
            _atmProofIsPdf = _atmCardFileName!.toLowerCase().endsWith('.pdf');
          }

          final existingDeposit = data['depositSlipUrl'] ?? data['deposit_slip_url'] ?? docs['depositSlipUrl'] ?? docs['deposit_slip_url'];
          if (existingDeposit != null && existingDeposit.toString().isNotEmpty) {
            _depositSlipUrl = existingDeposit.toString();
            _depositSlipFileName = (data['depositSlipFileName'] ?? data['deposit_slip_file_name'] ?? docs['depositSlipFileName'] ?? docs['deposit_slip_file_name'] ?? 'Deposit_Slip.jpg').toString();
            _depositSlipFeedback = "✅ Deposit Slip Ready";
            _depositSlipIsPdf = _depositSlipFileName!.toLowerCase().endsWith('.pdf');
          }
        });
      }
    }
  }

  @override
  void dispose() {
    AcademicTermService.currentTermNotifier.removeListener(_onActiveTermChanged);
    _saController.dispose();
    super.dispose();
  }

  Future<void> _handleUpload() async {
    try {
      final uid = _authService.currentUser?.id;
      final activeTerm = await AcademicTermService.syncActiveTerm();
      if (!mounted) return;
      setState(() => _activeTerm = activeTerm);

      final result = await Navigator.push(
        context,
        MaterialPageRoute(
          builder: (context) => IDCaptureScreen(
            expectedName: _studentFullName,
            expectedBirthdate: _studentBirthdate,
            targetTerm: activeTerm,
          ),
        ),
      );

      if (result == null || result is! Map) return;
      
      final bytes = result['bytes'] as Uint8List?;
      final originalName = result['fileName'] as String?;

      if (bytes == null || originalName == null) return;

      setState(() {
        _isUploading = true;
        _pdfFeedback = null;
      });

      if (uid == null) throw Exception("User not authenticated");

      final String storagePath =
          'submissions/$uid/DOC_${DateTime.now().millisecondsSinceEpoch}_$originalName';
      final String downloadUrl = await _storageService.uploadFile(
        path: storagePath,
        bytes: bytes,
      );

      String? frontDownloadUrl;
      String? backDownloadUrl;
      final frontBytes = result['frontBytes'] as Uint8List?;
      if (frontBytes != null) {
        try {
          frontDownloadUrl = await _storageService.uploadFile(
            path: 'submissions/$uid/ID_FRONT_${DateTime.now().millisecondsSinceEpoch}.jpg',
            bytes: frontBytes,
          );
        } catch (e) {
          debugPrint('Error uploading front ID: $e');
        }
      }

      final backBytes = result['backBytes'] as Uint8List?;
      if (backBytes != null) {
        try {
          backDownloadUrl = await _storageService.uploadFile(
            path: 'submissions/$uid/ID_BACK_${DateTime.now().millisecondsSinceEpoch}.jpg',
            bytes: backBytes,
          );
        } catch (e) {
          debugPrint('Error uploading back ID: $e');
        }
      }

      if (!mounted) return;

      setState(() {
        _isUploading = false;
        _pdfFeedback = "✅ Document Ready";
        _pdfFileName = originalName;
        _submissionPdfUrl = downloadUrl;
        _idFrontUrl = frontDownloadUrl;
        _idBackUrl = backDownloadUrl;
        _stickerAcademicYear = result['academicYear'] as String?;
        _stickerSemester = result['semester'] as String?;
        _stickerValidated = result['stickerValidated'] as bool?;
        _stickerOverriddenForAdmin = result['stickerOverriddenForAdmin'] as bool?;
        _frontNameMatches = result['frontNameMatches'] as bool?;
        _frontExtractedName = result['frontExtractedName'] as String?;
        _backBirthdate = result['backBirthdate'] as String?;
        _backBirthdateMatches = result['backBirthdateMatches'] as bool?;
      });
    } catch (e) {
      if (!mounted) return;
      setState(() {
        _isUploading = false;
        _pdfFeedback = "Error: ${e.toString()}";
      });
    }
  }

  // ──────────────────────────────────────────────────────────────────────────
  // Certificate of Registration (COR) — PDF upload + validation
  // ──────────────────────────────────────────────────────────────────────────

  Future<void> _handleCorUpload() async {
    if (!_idScanCompleted) {
      ScaffoldMessenger.of(context).showSnackBar(
        const SnackBar(
          content: Text('Please complete the School ID scan first. Your COR is uploaded after your ID is captured.'),
          backgroundColor: AppTheme.error,
          behavior: SnackBarBehavior.floating,
        ),
      );
      return;
    }

    FilePickerResult? picked;
    try {
      picked = await FilePicker.platform.pickFiles(
        type: FileType.custom,
        allowedExtensions: ['pdf'],
        withData: true,
      );
    } catch (e) {
      if (!mounted) return;
      ScaffoldMessenger.of(context).showSnackBar(
        SnackBar(content: Text('Failed to select file: $e'), backgroundColor: AppTheme.error),
      );
      return;
    }
    if (picked == null || picked.files.isEmpty) return;

    final file = picked.files.first;
    Uint8List? bytes = file.bytes;
    if (bytes == null && !kIsWeb && file.path != null) {
      try {
        bytes = await File(file.path!).readAsBytes();
      } catch (e) {
        debugPrint('Error reading COR from path: $e');
      }
    }
    if (!mounted) return;
    if (bytes == null) {
      ScaffoldMessenger.of(context).showSnackBar(
        const SnackBar(
          content: Text('Could not read file data. Please try another file.'),
          backgroundColor: AppTheme.error,
        ),
      );
      return;
    }

    final String fileName = file.name.isNotEmpty
        ? file.name
        : 'COR_${DateTime.now().millisecondsSinceEpoch}.pdf';

    // PDF-only enforcement: extension AND file signature must both be PDF
    if (!fileName.toLowerCase().endsWith('.pdf') || !CorValidationService.isPdfBytes(bytes)) {
      _showCorSimpleErrorDialog(
        title: 'PDF Files Only',
        message: 'Only PDF files are accepted for the Certificate of Registration. Please select your COR in PDF format.',
      );
      return;
    }
    if (bytes.lengthInBytes > CorValidationService.maxFileSizeBytes) {
      _showCorSimpleErrorDialog(
        title: 'File Too Large',
        message: 'Your COR PDF must be 10 MB or smaller. Please upload a smaller copy.',
      );
      return;
    }

    // Validation progress dialog
    StateSetter? dialogSetState;
    String progressSubtitle = 'Reading PDF text...';
    showDialog(
      context: context,
      barrierDismissible: false,
      builder: (ctx) => StatefulBuilder(
        builder: (context, setDialogState) {
          dialogSetState = setDialogState;
          return Center(
            child: Card(
              elevation: 8,
              shape: const RoundedRectangleBorder(borderRadius: BorderRadius.all(Radius.circular(16))),
              child: Padding(
                padding: const EdgeInsets.symmetric(horizontal: 24, vertical: 20),
                child: Column(
                  mainAxisSize: MainAxisSize.min,
                  children: [
                    const CircularProgressIndicator(color: Color(0xFF0F3260)),
                    const SizedBox(height: 16),
                    const Text(
                      'Validating your COR...',
                      style: TextStyle(fontWeight: FontWeight.bold, fontSize: 14),
                    ),
                    const SizedBox(height: 6),
                    Text(
                      progressSubtitle,
                      style: const TextStyle(color: Colors.grey, fontSize: 12),
                    ),
                  ],
                ),
              ),
            ),
          );
        },
      ),
    );

    CorScanResult? corResult;
    String? validationError;
    try {
      String expectedName = _studentFullName.trim();
      if (expectedName.isEmpty) {
        final uid = _authService.currentUser?.id;
        if (uid != null) {
          final profile = await _authService.getStudentProfile(uid);
          expectedName = (profile?['fullName'] ?? profile?['full_name'] ?? '').toString().trim();
        }
        if (expectedName.isEmpty) {
          final meta = _authService.currentUser?.userMetadata;
          expectedName = (meta?['fullName'] ?? meta?['full_name'] ?? '').toString().trim();
        }
        if (expectedName.isNotEmpty && mounted) {
          setState(() => _studentFullName = expectedName);
        }
      }

      corResult = await CorValidationService.validateCorPdf(
        bytes,
        expectedName: expectedName,
        onProgress: (status) => dialogSetState?.call(() => progressSubtitle = status),
      );
    } catch (e) {
      validationError = e.toString();
    } finally {
      if (mounted) Navigator.of(context, rootNavigator: true).pop(); // Dismiss progress dialog
    }
    if (!mounted) return;

    if (corResult == null) {
      _showCorSimpleErrorDialog(
        title: 'COR Validation Error',
        message: 'Something went wrong while validating your COR. Please try again.\n\n${validationError ?? ''}',
      );
      return;
    }
    if (!corResult.isValid) {
      _showCorValidationErrorDialog(corResult);
      return;
    }

    // Valid → upload to storage
    final validResult = corResult;
    setState(() {
      _isUploading = true;
      _corFeedback = null;
    });
    try {
      final uid = _authService.currentUser?.id;
      if (uid == null) throw Exception('User not authenticated');

      final safeName = fileName.replaceAll(RegExp(r'[^a-zA-Z0-9._-]'), '_');
      final downloadUrl = await _storageService.uploadFile(
        path: 'submissions/$uid/COR_${DateTime.now().millisecondsSinceEpoch}_$safeName',
        bytes: bytes,
      );
      if (!mounted) return;

      setState(() {
        _isUploading = false;
        _corUrl = downloadUrl;
        _corFileName = fileName;
        _corFeedback = '✅ COR Verified & Ready';
        _corValidated = true;
        _corNameMatches = validResult.nameMatches;
        _corYearMatches = validResult.yearMatches;
        _corSemesterMatches = validResult.semesterMatches;
        _corExtractedName = validResult.detectedName;
        _corAcademicYear = validResult.detectedAcademicYear;
        _corSemester = validResult.detectedSemester;
        _corEngine = validResult.engineUsed;
      });

      ScaffoldMessenger.of(context).showSnackBar(
        SnackBar(
          content: const Row(
            children: [
              Icon(LucideIcons.checkCircle2, color: Colors.white, size: 18),
              SizedBox(width: 10),
              Expanded(child: Text('COR verified and uploaded successfully!')),
            ],
          ),
          backgroundColor: const Color(0xFF10B981),
          behavior: SnackBarBehavior.floating,
          shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(12)),
        ),
      );
    } catch (e) {
      if (!mounted) return;
      setState(() {
        _isUploading = false;
        _corFeedback = 'Error: ${e.toString()}';
      });
    }
  }

  void _showCorSimpleErrorDialog({required String title, required String message}) {
    showDialog(
      context: context,
      builder: (ctx) => AlertDialog(
        shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(20)),
        title: Row(
          children: [
            const Icon(LucideIcons.alertCircle, color: Color(0xFFEF4444), size: 24),
            const SizedBox(width: 10),
            Expanded(child: Text(title, style: const TextStyle(fontWeight: FontWeight.bold, fontSize: 16))),
          ],
        ),
        content: Text(message, style: const TextStyle(fontSize: 13, height: 1.4)),
        actions: [
          TextButton(
            onPressed: () => Navigator.pop(ctx),
            child: const Text('OK', style: TextStyle(fontWeight: FontWeight.bold)),
          ),
        ],
      ),
    );
  }

  void _showCorValidationErrorDialog(CorScanResult result) {
    final term = result.targetTerm;
    final title = result.isReadable ? 'COR Verification Failed' : 'Unreadable COR';

    Widget row(String label, bool ok, String detail) {
      return Padding(
        padding: const EdgeInsets.symmetric(vertical: 3),
        child: Row(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            SizedBox(
              width: 104,
              child: Text(label, style: const TextStyle(fontSize: 12, fontWeight: FontWeight.w600)),
            ),
            Expanded(
              child: Text(
                '${ok ? '✅' : '❌'} $detail',
                textAlign: TextAlign.right,
                style: TextStyle(
                  fontSize: 12,
                  fontWeight: FontWeight.bold,
                  color: ok ? const Color(0xFF10B981) : const Color(0xFFEF4444),
                ),
              ),
            ),
          ],
        ),
      );
    }

    showDialog(
      context: context,
      barrierDismissible: false,
      builder: (ctx) => AlertDialog(
        shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(24)),
        title: Row(
          children: [
            Container(
              padding: const EdgeInsets.all(8),
              decoration: BoxDecoration(
                color: const Color(0xFFEF4444).withOpacity(0.12),
                shape: BoxShape.circle,
              ),
              child: const Icon(LucideIcons.shieldAlert, color: Color(0xFFEF4444), size: 24),
            ),
            const SizedBox(width: 12),
            Expanded(child: Text(title, style: const TextStyle(fontWeight: FontWeight.bold, fontSize: 16))),
          ],
        ),
        content: SingleChildScrollView(
          child: Column(
            mainAxisSize: MainAxisSize.min,
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Text(result.message, style: const TextStyle(fontSize: 13, height: 1.45)),
              if (result.isReadable) ...[
                const SizedBox(height: 16),
                Container(
                  padding: const EdgeInsets.all(12),
                  decoration: BoxDecoration(
                    color: Colors.black.withOpacity(0.04),
                    borderRadius: BorderRadius.circular(12),
                    border: Border.all(color: Colors.grey.withOpacity(0.2)),
                  ),
                  child: Column(
                    children: [
                      row('Name:', result.nameMatches, result.nameMatches ? 'Matched' : 'Mismatch'),
                      row(
                        'Academic Year:',
                        result.yearMatches,
                        result.yearMatches
                            ? term.academicYear
                            : '${result.detectedAcademicYear ?? 'Not found'} (need ${term.academicYear})',
                      ),
                      row(
                        'Semester:',
                        result.semesterMatches,
                        result.semesterMatches
                            ? term.semester
                            : '${result.detectedSemester ?? 'Not found'} (need ${term.semester})',
                      ),
                    ],
                  ),
                ),
              ],
            ],
          ),
        ),
        actions: [
          TextButton(
            onPressed: () => Navigator.pop(ctx),
            child: const Text('Cancel', style: TextStyle(fontWeight: FontWeight.bold)),
          ),
          ElevatedButton(
            onPressed: () {
              Navigator.pop(ctx);
              _handleCorUpload();
            },
            style: ElevatedButton.styleFrom(
              backgroundColor: const Color(0xFF0F3260),
              foregroundColor: Colors.white,
              shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(12)),
            ),
            child: const Text('Choose Another PDF', style: TextStyle(fontWeight: FontWeight.bold)),
          ),
        ],
      ),
    );
  }

  void _showDocumentSelectionSheet(String docType) {
    final bool isDeposit = docType == 'Deposit Slip';
    final IconData headerIcon = isDeposit ? LucideIcons.fileText : LucideIcons.creditCard;
    final String subtitleText = isDeposit
        ? 'Choose submission method for bank deposit slip or receipt'
        : 'Choose submission method for Landbank ATM card proof';

    showModalBottomSheet(
      context: context,
      isScrollControlled: true,
      backgroundColor: Colors.transparent,
      builder: (ctx) {
        final bottomPadding = MediaQuery.of(ctx).padding.bottom;
        return Container(
          decoration: BoxDecoration(
            color: context.bgC,
            borderRadius: const BorderRadius.vertical(top: Radius.circular(28)),
            boxShadow: [
              BoxShadow(
                color: Colors.black.withOpacity(0.18),
                blurRadius: 24,
                offset: const Offset(0, -6),
              ),
            ],
          ),
          padding: EdgeInsets.fromLTRB(20, 16, 20, bottomPadding > 0 ? bottomPadding + 16 : 28),
          child: Column(
            mainAxisSize: MainAxisSize.min,
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              Center(
                child: Container(
                  width: 44,
                  height: 4,
                  decoration: BoxDecoration(
                    color: Colors.grey.withOpacity(0.35),
                    borderRadius: BorderRadius.circular(2),
                  ),
                ),
              ),
              const SizedBox(height: 20),
              Row(
                children: [
                  Container(
                    padding: const EdgeInsets.all(12),
                    decoration: BoxDecoration(
                      gradient: const LinearGradient(
                        colors: [Color(0xFF0F3260), Color(0xFF1E4E8C)],
                        begin: Alignment.topLeft,
                        end: Alignment.bottomRight,
                      ),
                      borderRadius: BorderRadius.circular(16),
                      boxShadow: [
                        BoxShadow(
                          color: const Color(0xFF0F3260).withOpacity(0.2),
                          blurRadius: 8,
                          offset: const Offset(0, 3),
                        ),
                      ],
                    ),
                    child: Icon(headerIcon, color: Colors.white, size: 22),
                  ),
                  const SizedBox(width: 14),
                  Expanded(
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        Text(
                          docType,
                          style: TextStyle(
                            fontWeight: FontWeight.bold,
                            fontSize: 17,
                            color: context.textPri,
                          ),
                        ),
                        const SizedBox(height: 2),
                        Text(
                          subtitleText,
                          style: TextStyle(fontSize: 12, color: context.textSec),
                        ),
                      ],
                    ),
                  ),
                ],
              ),
              const SizedBox(height: 22),

              Text(
                'SUBMISSION METHOD',
                style: TextStyle(
                  fontSize: 11,
                  fontWeight: FontWeight.w700,
                  letterSpacing: 0.8,
                  color: context.textSec,
                ),
              ),
              const SizedBox(height: 12),

              // Option 1: File Picker (Documents / PDF / Images)
              _buildMethodCard(
                title: 'Browse Files / Documents',
                subtitle: 'Select a PDF document or image file from your device',
                badgeText: 'Option 1',
                badgeColor: const Color(0xFF2563EB),
                icon: LucideIcons.fileUp,
                iconBg: const Color(0xFF2563EB),
                onTap: () {
                  Navigator.pop(ctx);
                  _pickProofFromFile(docType);
                },
              ),
              const SizedBox(height: 12),

              // Option 2: Gallery Photo
              _buildMethodCard(
                title: 'Upload Photo from Gallery',
                subtitle: 'Choose an existing photo from your gallery',
                badgeText: 'Option 2',
                badgeColor: const Color(0xFF10B981),
                icon: LucideIcons.image,
                iconBg: const Color(0xFF10B981),
                onTap: () {
                  Navigator.pop(ctx);
                  _pickProofFromGallery(docType);
                },
              ),
              const SizedBox(height: 12),

              // Option 3: Camera
              _buildMethodCard(
                title: 'Take Photo / Scan',
                subtitle: 'Use camera to take a photo of your $docType',
                badgeText: 'Option 3',
                badgeColor: const Color(0xFF0F3260),
                icon: LucideIcons.camera,
                iconBg: const Color(0xFF0F3260),
                onTap: () {
                  Navigator.pop(ctx);
                  _captureProofWithCamera(docType);
                },
              ),
              const SizedBox(height: 16),

              // Guidance Note
              Container(
                padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 10),
                decoration: BoxDecoration(
                  color: const Color(0xFFFBC02D).withOpacity(0.1),
                  borderRadius: BorderRadius.circular(12),
                  border: Border.all(color: const Color(0xFFFBC02D).withOpacity(0.3)),
                ),
                child: Row(
                  children: [
                    const Icon(LucideIcons.info, size: 16, color: Color(0xFFB78103)),
                    const SizedBox(width: 10),
                    Expanded(
                      child: Text(
                        isDeposit
                            ? 'Ensure the transaction date, deposit amount, and account number are clearly visible.'
                            : 'Ensure your full name and account number are sharply visible and not blurred.',
                        style: TextStyle(
                          fontSize: 11.5,
                          fontWeight: FontWeight.w500,
                          color: context.textPri,
                        ),
                      ),
                    ),
                  ],
                ),
              ),
            ],
          ),
        );
      },
    );
  }

  Widget _buildMethodCard({
    required String title,
    required String subtitle,
    required String badgeText,
    required Color badgeColor,
    required IconData icon,
    required Color iconBg,
    required VoidCallback onTap,
  }) {
    return InkWell(
      onTap: onTap,
      borderRadius: BorderRadius.circular(16),
      child: Container(
        padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 14),
        decoration: BoxDecoration(
          color: context.surfaceC,
          borderRadius: BorderRadius.circular(16),
          border: Border.all(color: context.crispBorder),
          boxShadow: [
            BoxShadow(
              color: Colors.black.withOpacity(0.02),
              blurRadius: 6,
              offset: const Offset(0, 2),
            ),
          ],
        ),
        child: Row(
          children: [
            Container(
              padding: const EdgeInsets.all(12),
              decoration: BoxDecoration(
                color: iconBg.withOpacity(0.12),
                shape: BoxShape.circle,
              ),
              child: Icon(icon, color: iconBg, size: 22),
            ),
            const SizedBox(width: 12),
            Expanded(
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Row(
                    crossAxisAlignment: CrossAxisAlignment.center,
                    children: [
                      Expanded(
                        child: Text(
                          title,
                          style: TextStyle(
                            fontWeight: FontWeight.bold,
                            fontSize: 13.5,
                            color: context.textPri,
                          ),
                        ),
                      ),
                      const SizedBox(width: 6),
                      Container(
                        padding: const EdgeInsets.symmetric(horizontal: 6, vertical: 2),
                        decoration: BoxDecoration(
                          color: badgeColor.withOpacity(0.1),
                          borderRadius: BorderRadius.circular(6),
                        ),
                        child: Text(
                          badgeText,
                          style: TextStyle(
                            fontSize: 9.5,
                            fontWeight: FontWeight.w700,
                            color: badgeColor,
                          ),
                        ),
                      ),
                    ],
                  ),
                  const SizedBox(height: 3),
                  Text(
                    subtitle,
                    style: TextStyle(fontSize: 11.5, color: context.textSec),
                  ),
                ],
              ),
            ),
            const SizedBox(width: 6),
            Icon(LucideIcons.chevronRight, color: context.textSec, size: 18),
          ],
        ),
      ),
    );
  }

  Future<void> _pickProofFromFile(String docType) async {
    try {
      final result = await FilePicker.platform.pickFiles(
        type: FileType.custom,
        allowedExtensions: ['pdf', 'jpg', 'jpeg', 'png'],
        withData: true,
      );

      if (result == null || result.files.isEmpty) return;

      final file = result.files.first;
      Uint8List? bytes = file.bytes;
      if (bytes == null && !kIsWeb && file.path != null) {
        try {
          bytes = await File(file.path!).readAsBytes();
        } catch (e) {
          debugPrint('Error reading file from path: $e');
        }
      }

      if (bytes == null) {
        if (!mounted) return;
        ScaffoldMessenger.of(context).showSnackBar(
          const SnackBar(
            content: Text('Could not read file data. Please try another file.'),
            backgroundColor: AppTheme.error,
          ),
        );
        return;
      }

      final fileName = file.name.isNotEmpty
          ? file.name
          : '${docType.replaceAll(' ', '_')}_${DateTime.now().millisecondsSinceEpoch}';
      final bool isPdf = fileName.toLowerCase().endsWith('.pdf');

      await _processSelectedProof(
        initialBytes: bytes,
        fileName: fileName,
        docType: docType,
        sourceDescription: isPdf ? 'PDF File' : 'Document File',
        isPdf: isPdf,
      );
    } catch (e) {
      if (!mounted) return;
      ScaffoldMessenger.of(context).showSnackBar(
        SnackBar(
          content: Text('Failed to select file: $e'),
          backgroundColor: AppTheme.error,
        ),
      );
    }
  }

  Future<void> _pickProofFromGallery(String docType) async {
    try {
      final XFile? image = await _imagePicker.pickImage(
        source: ImageSource.gallery,
        maxWidth: 1600,
        maxHeight: 1600,
        imageQuality: 88,
      );

      if (image == null) return;

      final bytes = await image.readAsBytes();
      final originalName = image.name.isNotEmpty
          ? image.name
          : '${docType.replaceAll(' ', '_')}_${DateTime.now().millisecondsSinceEpoch}.jpg';

      await _processSelectedProof(
        initialBytes: bytes,
        fileName: originalName,
        docType: docType,
        sourceDescription: 'Gallery',
        isPdf: false,
      );
    } catch (e) {
      debugPrint('Gallery picker error: $e. Falling back to FilePicker.');
      if (!mounted) return;
      _pickProofFromFile(docType);
    }
  }

  Future<void> _captureProofWithCamera(String docType) async {
    try {
      final XFile? image = await _imagePicker.pickImage(
        source: ImageSource.camera,
        maxWidth: 1600,
        maxHeight: 1600,
        imageQuality: 88,
      );

      if (image == null) return;

      final bytes = await image.readAsBytes();
      final originalName = image.name.isNotEmpty
          ? image.name
          : '${docType.replaceAll(' ', '_')}_${DateTime.now().millisecondsSinceEpoch}.jpg';

      await _processSelectedProof(
        initialBytes: bytes,
        fileName: originalName,
        docType: docType,
        sourceDescription: 'Camera',
        isPdf: false,
      );
    } catch (e) {
      if (!mounted) return;
      ScaffoldMessenger.of(context).showSnackBar(
        SnackBar(
          content: Text('Camera unavailable: $e. You can use Browse Files instead.'),
          backgroundColor: AppTheme.error,
        ),
      );
    }
  }

  Future<void> _processSelectedProof({
    required Uint8List initialBytes,
    required String fileName,
    required String docType,
    required String sourceDescription,
    required bool isPdf,
  }) async {
    Uint8List finalBytes = initialBytes;

    if (!isPdf) {
      // 1. Interactive CamScanner-like cropping, alignment, and enhancement
      final cropped = await Navigator.push<Uint8List>(
        context,
        MaterialPageRoute(
          builder: (context) => DocumentCropScreen(
            imageBytes: initialBytes,
            title: 'Crop & Enhance $docType',
            isIdCard: docType == 'ATM Card' || docType == 'ATM Proof',
          ),
        ),
      );
      if (cropped == null) return;
      finalBytes = cropped;
    }

    // 2. If it is ATM Proof, validate account holder name and SA number
    if (docType == 'ATM Proof' || docType == 'ATM Card') {
      final enteredSa = _saController.text.trim();
      if (enteredSa.isEmpty) {
        if (!mounted) return;
        showDialog(
          context: context,
          builder: (ctx) => AlertDialog(
            shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(20)),
            title: const Row(
              children: [
                Icon(LucideIcons.alertCircle, color: Color(0xFFFBC02D), size: 24),
                SizedBox(width: 10),
                Text('SA Number Required', style: TextStyle(fontWeight: FontWeight.bold, fontSize: 16)),
              ],
            ),
            content: const Text(
              'Please enter your SA Number in Step 1 before scanning your ATM card so ScholarDoc can verify it.',
              style: TextStyle(fontSize: 13, height: 1.4),
            ),
            actions: [
              TextButton(
                onPressed: () => Navigator.pop(ctx),
                child: const Text('OK', style: TextStyle(fontWeight: FontWeight.bold)),
              ),
            ],
          ),
        );
        return;
      }

      if (!mounted) return;
      StateSetter? dialogSetState;
      String progressSubtitle = 'Optimizing image for fast OCR...';

      showDialog(
        context: context,
        barrierDismissible: false,
        builder: (ctx) => StatefulBuilder(
          builder: (context, setDialogState) {
            dialogSetState = setDialogState;
            return Center(
              child: Card(
                elevation: 8,
                shape: const RoundedRectangleBorder(borderRadius: BorderRadius.all(Radius.circular(16))),
                child: Padding(
                  padding: const EdgeInsets.symmetric(horizontal: 24, vertical: 20),
                  child: Column(
                    mainAxisSize: MainAxisSize.min,
                    children: [
                      const CircularProgressIndicator(color: Color(0xFF0F3260)),
                      const SizedBox(height: 16),
                      const Text(
                        'Verifying ATM Proof with AI...',
                        style: TextStyle(fontWeight: FontWeight.bold, fontSize: 14),
                      ),
                      const SizedBox(height: 6),
                      Text(
                        progressSubtitle,
                        style: const TextStyle(color: Colors.grey, fontSize: 12),
                      ),
                    ],
                  ),
                ),
              ),
            );
          },
        ),
      );

      AtmProofScanResult atmResult;
      try {
        atmResult = await DocumentAIScannerService.scanAtmProof(
          finalBytes,
          expectedName: _studentFullName,
          expectedSaNumber: enteredSa,
          onProgress: (status) {
            dialogSetState?.call(() {
              progressSubtitle = status;
            });
          },
        );
      } catch (e) {
        atmResult = AtmProofScanResult(
          isValid: false,
          nameMatches: false,
          saMatches: false,
          rawExtractedText: '',
          engineUsed: 'none',
          message: e.toString(),
        );
      } finally {
        if (mounted) Navigator.pop(context); // Dismiss loading dialog
      }

      if (!atmResult.isValid) {
        if (!mounted) return;
        _showAtmVerificationErrorDialog(
          initialBytes: initialBytes,
          atmResult: atmResult,
          docType: docType,
          fileName: fileName,
          sourceDescription: sourceDescription,
        );
        return;
      }

      setState(() {
        _atmProofNameMatches = true;
        _atmProofSaMatches = true;
        _atmExtractedName = atmResult.accountName;
        _atmExtractedSaNumber = atmResult.saNumber;
      });
    }

    ImageQualityResult? quality;
    if (!isPdf) {
      try {
        quality = await ImageQualityService.analyzeQuality(finalBytes);
      } catch (e) {
        debugPrint('Quality analysis skipped: $e');
      }
    }

    if (!mounted) return;

    _showProofPreviewSheet(
      bytes: finalBytes,
      fileName: fileName,
      docType: docType,
      sourceDescription: sourceDescription,
      isPdf: isPdf,
      quality: quality,
    );
  }

  void _showAtmVerificationErrorDialog({
    required Uint8List initialBytes,
    required AtmProofScanResult atmResult,
    required String docType,
    required String fileName,
    required String sourceDescription,
  }) {
    String title = 'ATM Proof Verification Failed';
    String message = '';
    final enteredSa = _saController.text.trim();

    if (atmResult.accountName == null && atmResult.saNumber == null) {
      title = 'Unreadable Document';
      message = "We couldn't read the document clearly. Please retake the scan with better lighting and ensure all details are visible.";
    } else if (!atmResult.nameMatches && !atmResult.saMatches) {
      message = "The account holder's name and SA number do not match your registered information. Please upload the correct ATM Proof.";
    } else if (!atmResult.nameMatches) {
      message = "The account holder's name (${atmResult.accountName ?? 'Not detected'}) does not match your registered profile name ($_studentFullName). Please upload your own ATM proof.";
    } else if (!atmResult.saMatches) {
      message = "The SA / account number (${atmResult.saNumber ?? 'Not detected'}) does not match the SA number entered ($enteredSa). Please check your SA number or upload the correct ATM proof.";
    } else {
      message = atmResult.message.isNotEmpty
          ? atmResult.message
          : "Verification failed. Please ensure the card details are clearly visible and match your records.";
    }

    showDialog(
      context: context,
      barrierDismissible: false,
      builder: (ctx) => AlertDialog(
        shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(24)),
        title: Row(
          children: [
            Container(
              padding: const EdgeInsets.all(8),
              decoration: BoxDecoration(
                color: const Color(0xFFEF4444).withOpacity(0.12),
                shape: BoxShape.circle,
              ),
              child: const Icon(LucideIcons.shieldAlert, color: Color(0xFFEF4444), size: 24),
            ),
            const SizedBox(width: 12),
            Expanded(
              child: Text(
                title,
                style: const TextStyle(fontWeight: FontWeight.bold, fontSize: 16),
              ),
            ),
          ],
        ),
        content: Column(
          mainAxisSize: MainAxisSize.min,
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Text(
              message,
              style: const TextStyle(fontSize: 13, height: 1.45),
            ),
            const SizedBox(height: 16),
            Container(
              padding: const EdgeInsets.all(12),
              decoration: BoxDecoration(
                color: Colors.black.withOpacity(0.04),
                borderRadius: BorderRadius.circular(12),
                border: Border.all(color: Colors.grey.withOpacity(0.2)),
              ),
              child: Column(
                children: [
                  Row(
                    mainAxisAlignment: MainAxisAlignment.spaceBetween,
                    children: [
                      const Text('Name Match:', style: TextStyle(fontSize: 12, fontWeight: FontWeight.w600)),
                      Text(
                        atmResult.nameMatches ? '✅ Matched' : '❌ Mismatch',
                        style: TextStyle(
                          fontSize: 12,
                          fontWeight: FontWeight.bold,
                          color: atmResult.nameMatches ? const Color(0xFF10B981) : const Color(0xFFEF4444),
                        ),
                      ),
                    ],
                  ),
                  const SizedBox(height: 6),
                  Row(
                    mainAxisAlignment: MainAxisAlignment.spaceBetween,
                    children: [
                      const Text('SA Number Match:', style: TextStyle(fontSize: 12, fontWeight: FontWeight.w600)),
                      Text(
                        atmResult.saMatches ? '✅ Matched' : '❌ Mismatch',
                        style: TextStyle(
                          fontSize: 12,
                          fontWeight: FontWeight.bold,
                          color: atmResult.saMatches ? const Color(0xFF10B981) : const Color(0xFFEF4444),
                        ),
                      ),
                    ],
                  ),
                ],
              ),
            ),
          ],
        ),
        actions: [
          OutlinedButton(
            onPressed: () {
              Navigator.pop(ctx);
              _processSelectedProof(
                initialBytes: initialBytes,
                fileName: fileName,
                docType: docType,
                sourceDescription: sourceDescription,
                isPdf: false,
              );
            },
            style: OutlinedButton.styleFrom(
              side: const BorderSide(color: Color(0xFF0F3260)),
              shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(12)),
            ),
            child: const Text('Adjust / Crop', style: TextStyle(color: Color(0xFF0F3260), fontWeight: FontWeight.bold)),
          ),
          ElevatedButton(
            onPressed: () {
              Navigator.pop(ctx);
              _showDocumentSelectionSheet(docType);
            },
            style: ElevatedButton.styleFrom(
              backgroundColor: const Color(0xFF0F3260),
              foregroundColor: Colors.white,
              shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(12)),
            ),
            child: const Text('Retake / Re-upload', style: TextStyle(fontWeight: FontWeight.bold)),
          ),
        ],
      ),
    );
  }

  void _showProofPreviewSheet({
    required Uint8List bytes,
    required String fileName,
    required String docType,
    required String sourceDescription,
    required bool isPdf,
    ImageQualityResult? quality,
  }) {
    showModalBottomSheet(
      context: context,
      isScrollControlled: true,
      backgroundColor: Colors.transparent,
      builder: (ctx) => Container(
        height: MediaQuery.of(context).size.height * 0.8,
        decoration: BoxDecoration(
          color: context.bgC,
          borderRadius: const BorderRadius.vertical(top: Radius.circular(28)),
          boxShadow: [
            BoxShadow(
              color: Colors.black.withOpacity(0.18),
              blurRadius: 24,
              offset: const Offset(0, -6),
            ),
          ],
        ),
        padding: const EdgeInsets.fromLTRB(24, 16, 24, 28),
        child: Column(
          children: [
            Center(
              child: Container(
                width: 44,
                height: 4,
                decoration: BoxDecoration(
                  color: Colors.grey.withOpacity(0.35),
                  borderRadius: BorderRadius.circular(2),
                ),
              ),
            ),
            const SizedBox(height: 16),
            Row(
              children: [
                Expanded(
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      Text(
                        'Review $docType',
                        style: TextStyle(
                          fontWeight: FontWeight.bold,
                          fontSize: 18,
                          color: context.textPri,
                        ),
                      ),
                      const SizedBox(height: 2),
                      Text(
                        'Confirm your document before uploading',
                        style: TextStyle(fontSize: 12, color: context.textSec),
                      ),
                    ],
                  ),
                ),
                Container(
                  padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 5),
                  decoration: BoxDecoration(
                    color: const Color(0xFF0F3260).withOpacity(0.08),
                    borderRadius: BorderRadius.circular(10),
                    border: Border.all(color: const Color(0xFF0F3260).withOpacity(0.2)),
                  ),
                  child: Row(
                    mainAxisSize: MainAxisSize.min,
                    children: [
                      Icon(
                        isPdf ? LucideIcons.fileText : LucideIcons.image,
                        size: 14,
                        color: const Color(0xFF0F3260),
                      ),
                      const SizedBox(width: 6),
                      Text(
                        sourceDescription,
                        style: const TextStyle(
                          fontSize: 11,
                          fontWeight: FontWeight.w700,
                          color: Color(0xFF0F3260),
                        ),
                      ),
                    ],
                  ),
                ),
              ],
            ),
            const SizedBox(height: 16),

            // Preview Container
            Expanded(
              child: Container(
                width: double.infinity,
                decoration: BoxDecoration(
                  color: Colors.black.withOpacity(0.03),
                  borderRadius: BorderRadius.circular(20),
                  border: Border.all(color: context.crispBorder),
                ),
                child: isPdf
                    ? Center(
                        child: Padding(
                          padding: const EdgeInsets.all(24),
                          child: Column(
                            mainAxisAlignment: MainAxisAlignment.center,
                            children: [
                              Container(
                                padding: const EdgeInsets.all(18),
                                decoration: BoxDecoration(
                                  color: const Color(0xFFEF4444).withOpacity(0.1),
                                  shape: BoxShape.circle,
                                ),
                                child: const Icon(
                                  LucideIcons.fileText,
                                  size: 48,
                                  color: Color(0xFFEF4444),
                                ),
                              ),
                              const SizedBox(height: 16),
                              Text(
                                fileName,
                                style: TextStyle(
                                  fontWeight: FontWeight.bold,
                                  fontSize: 14,
                                  color: context.textPri,
                                ),
                                textAlign: TextAlign.center,
                                maxLines: 2,
                                overflow: TextOverflow.ellipsis,
                              ),
                              const SizedBox(height: 6),
                              Text(
                                'PDF Document • ${(bytes.lengthInBytes / 1024).toStringAsFixed(1)} KB',
                                style: TextStyle(fontSize: 12, color: context.textSec),
                              ),
                              const SizedBox(height: 12),
                              Container(
                                padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 4),
                                decoration: BoxDecoration(
                                  color: const Color(0xFF10B981).withOpacity(0.1),
                                  borderRadius: BorderRadius.circular(8),
                                ),
                                child: const Text(
                                  'Ready for Upload',
                                  style: TextStyle(
                                    fontSize: 11,
                                    fontWeight: FontWeight.bold,
                                    color: Color(0xFF059669),
                                  ),
                                ),
                              ),
                            ],
                          ),
                        ),
                      )
                    : ClipRRect(
                        borderRadius: BorderRadius.circular(20),
                        child: Image.memory(
                          bytes,
                          fit: BoxFit.contain,
                        ),
                      ),
              ),
            ),
            const SizedBox(height: 14),

            // ATM AI Verification badge (if verified)
            if ((docType == 'ATM Proof' || docType == 'ATM Card') &&
                _atmProofNameMatches == true &&
                _atmProofSaMatches == true)
              Container(
                margin: const EdgeInsets.only(bottom: 10),
                padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 10),
                decoration: BoxDecoration(
                  color: const Color(0xFF10B981).withOpacity(0.09),
                  borderRadius: BorderRadius.circular(12),
                  border: Border.all(color: const Color(0xFF10B981).withOpacity(0.35)),
                ),
                child: Row(
                  children: [
                    const Icon(LucideIcons.badgeCheck, size: 18, color: Color(0xFF059669)),
                    const SizedBox(width: 10),
                    Expanded(
                      child: Column(
                        crossAxisAlignment: CrossAxisAlignment.start,
                        children: [
                          const Text(
                            'AI Identity & Account Match Confirmed',
                            style: TextStyle(
                              fontSize: 12,
                              fontWeight: FontWeight.bold,
                              color: Color(0xFF059669),
                            ),
                          ),
                          Text(
                            'Holder: ${_atmExtractedName ?? _studentFullName} • SA: ${_atmExtractedSaNumber ?? _saController.text}',
                            style: TextStyle(fontSize: 11, color: context.textSec),
                          ),
                        ],
                      ),
                    ),
                  ],
                ),
              ),

            // Quality indicator banner (if analyzed)
            if (quality != null)
              Container(
                padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 10),
                decoration: BoxDecoration(
                  color: quality.isBlurry
                      ? const Color(0xFFEF4444).withOpacity(0.08)
                      : const Color(0xFF10B981).withOpacity(0.08),
                  borderRadius: BorderRadius.circular(12),
                  border: Border.all(
                    color: quality.isBlurry
                        ? const Color(0xFFEF4444).withOpacity(0.3)
                        : const Color(0xFF10B981).withOpacity(0.3),
                  ),
                ),
                child: Row(
                  children: [
                    Icon(
                      quality.isBlurry ? LucideIcons.alertTriangle : LucideIcons.checkCircle,
                      size: 16,
                      color: quality.isBlurry ? const Color(0xFFEF4444) : const Color(0xFF10B981),
                    ),
                    const SizedBox(width: 10),
                    Expanded(
                      child: Text(
                        quality.isBlurry
                            ? 'Photo may be blurry (${quality.sharpnessPercent}% clarity). Please make sure account numbers are readable.'
                            : 'Sharp & clear scan (${quality.sharpnessPercent}% clarity). Ready for submission.',
                        style: TextStyle(
                          fontSize: 11.5,
                          fontWeight: FontWeight.w600,
                          color: quality.isBlurry ? const Color(0xFFEF4444) : const Color(0xFF059669),
                        ),
                      ),
                    ),
                  ],
                ),
              ),
            const SizedBox(height: 16),

            // Action Buttons
            Row(
              children: [
                Expanded(
                  child: SizedBox(
                    height: 50,
                    child: OutlinedButton.icon(
                      onPressed: () {
                        Navigator.pop(ctx);
                        _showDocumentSelectionSheet(docType);
                      },
                      icon: const Icon(LucideIcons.refreshCw, size: 16),
                      label: const Text('Retake / Change', style: TextStyle(fontWeight: FontWeight.bold)),
                      style: OutlinedButton.styleFrom(
                        foregroundColor: context.textPri,
                        side: BorderSide(color: context.crispBorder),
                        shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(14)),
                      ),
                    ),
                  ),
                ),
                const SizedBox(width: 12),
                Expanded(
                  child: SizedBox(
                    height: 50,
                    child: ElevatedButton.icon(
                      onPressed: () {
                        Navigator.pop(ctx);
                        _uploadProofBytes(bytes, fileName, docType);
                      },
                      icon: const Icon(LucideIcons.check, size: 18),
                      label: Text('Confirm $docType', style: const TextStyle(fontWeight: FontWeight.bold)),
                      style: ElevatedButton.styleFrom(
                        backgroundColor: const Color(0xFF0F3260),
                        foregroundColor: Colors.white,
                        elevation: 2,
                        shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(14)),
                      ),
                    ),
                  ),
                ),
              ],
            ),
          ],
        ),
      ),
    );
  }

  Future<void> _uploadProofBytes(Uint8List bytes, String originalName, String docType) async {
    final bool isDeposit = docType == 'Deposit Slip';
    setState(() {
      _isUploading = true;
      if (isDeposit) {
        _depositSlipFeedback = null;
      } else {
        _atmCardFeedback = null;
      }
    });

    try {
      final uid = _authService.currentUser?.id;
      if (uid == null) throw Exception("User not authenticated");

      final safeName = originalName.replaceAll(RegExp(r'[^a-zA-Z0-9._-]'), '_');
      final prefix = isDeposit ? 'DEPOSIT' : 'ATM';
      final String storagePath =
          'submissions/$uid/${prefix}_${DateTime.now().millisecondsSinceEpoch}_$safeName';

      final String downloadUrl = await _storageService.uploadFile(
        path: storagePath,
        bytes: bytes,
      );

      if (!mounted) return;

      setState(() {
        _isUploading = false;
        final bool isPdf = originalName.toLowerCase().endsWith('.pdf');
        if (isDeposit) {
          _depositSlipFeedback = "✅ Deposit Slip Ready";
          _depositSlipFileName = originalName;
          _depositSlipUrl = downloadUrl;
          _depositSlipBytes = bytes;
          _depositSlipIsPdf = isPdf;
        } else {
          _atmCardFeedback = "✅ ATM Proof Ready";
          _atmCardFileName = originalName;
          _atmCardUrl = downloadUrl;
          _atmProofBytes = bytes;
          _atmProofIsPdf = isPdf;
        }
      });

      ScaffoldMessenger.of(context).showSnackBar(
        SnackBar(
          content: Row(
            children: [
              const Icon(LucideIcons.checkCircle2, color: Colors.white, size: 18),
              const SizedBox(width: 10),
              Expanded(child: Text('$docType uploaded successfully and ready for submission!')),
            ],
          ),
          backgroundColor: const Color(0xFF10B981),
          behavior: SnackBarBehavior.floating,
          shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(12)),
        ),
      );
    } catch (e) {
      if (!mounted) return;
      setState(() {
        _isUploading = false;
        if (isDeposit) {
          _depositSlipFeedback = "Error: ${e.toString()}";
        } else {
          _atmCardFeedback = "Error: ${e.toString()}";
        }
      });
      ScaffoldMessenger.of(context).showSnackBar(
        SnackBar(
          content: Text('Upload failed: $e'),
          backgroundColor: AppTheme.error,
          behavior: SnackBarBehavior.floating,
        ),
      );
    }
  }

  void _showReviewSheet(String label, String fileName) {
    final bool isCor = label.contains('Certificate of Registration');
    final bool isAtm = !isCor && (label.contains('ATM') || fileName == _atmCardFileName);
    final bool isDeposit = !isCor && (label.contains('Deposit') || fileName == _depositSlipFileName);
    final bool isBankDoc = isAtm || isDeposit;
    final String docType = isDeposit ? 'Deposit Slip' : (isAtm ? 'ATM Proof' : 'Document');

    final Uint8List? docBytes = isDeposit ? _depositSlipBytes : (isAtm ? _atmProofBytes : null);
    final String? docUrl = isCor
        ? _corUrl
        : (isDeposit ? _depositSlipUrl : (isAtm ? _atmCardUrl : _submissionPdfUrl));
    final bool isPdf = isCor || fileName.toLowerCase().endsWith('.pdf') || (isDeposit ? _depositSlipIsPdf : (isAtm ? _atmProofIsPdf : true));

    showModalBottomSheet(
      context: context,
      isScrollControlled: true,
      backgroundColor: Colors.transparent,
      builder: (context) {
        final bottomPadding = MediaQuery.of(context).padding.bottom;
        return Container(
          height: MediaQuery.of(context).size.height * 0.80,
          decoration: BoxDecoration(
            color: context.bgC,
            borderRadius: const BorderRadius.vertical(top: Radius.circular(32)),
          ),
          padding: EdgeInsets.fromLTRB(24, 16, 24, bottomPadding > 0 ? bottomPadding + 10 : 20),
          child: Column(
            children: [
              Container(
                width: 40,
                height: 4,
                decoration: BoxDecoration(
                  color: Colors.grey.withOpacity(0.3),
                  borderRadius: BorderRadius.circular(2),
                ),
              ),
              const SizedBox(height: 16),
              Row(
                children: [
                  Container(
                    padding: const EdgeInsets.all(10),
                    decoration: BoxDecoration(
                      color: AppTheme.primaryColor.withOpacity(0.1),
                      borderRadius: BorderRadius.circular(12),
                    ),
                    child: Icon(
                      isCor
                          ? LucideIcons.graduationCap
                          : (isDeposit
                              ? LucideIcons.fileText
                              : (isAtm ? LucideIcons.creditCard : LucideIcons.eye)),
                      color: AppTheme.primaryColor,
                      size: 20,
                    ),
                  ),
                  const SizedBox(width: 16),
                  Expanded(
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        Text(
                          isCor ? 'COR Review' : (isBankDoc ? '$docType Review' : 'Document Review'),
                          style: const TextStyle(
                            fontWeight: FontWeight.bold,
                            fontSize: 18,
                          ),
                        ),
                        Text(
                          label,
                          style: TextStyle(color: context.textSec, fontSize: 13),
                        ),
                      ],
                    ),
                  ),
                ],
              ),
              const SizedBox(height: 16),
              Expanded(
                child: Container(
                  width: double.infinity,
                  decoration: BoxDecoration(
                    color: context.surfaceC,
                    borderRadius: BorderRadius.circular(20),
                    border: Border.all(color: context.crispBorder),
                  ),
                  child: Column(
                    children: [
                      Expanded(
                        child: Padding(
                          padding: const EdgeInsets.fromLTRB(16, 16, 16, 8),
                          child: Center(
                            child: (!isPdf && docBytes != null)
                                ? ClipRRect(
                                    borderRadius: BorderRadius.circular(16),
                                    child: Image.memory(
                                      docBytes,
                                      fit: BoxFit.contain,
                                    ),
                                  )
                                : (!isPdf && docUrl != null)
                                    ? ClipRRect(
                                        borderRadius: BorderRadius.circular(16),
                                        child: Image.network(
                                          docUrl,
                                          fit: BoxFit.contain,
                                          errorBuilder: (context, error, stackTrace) => Icon(
                                            isDeposit ? LucideIcons.fileText : LucideIcons.creditCard,
                                            size: 56,
                                            color: AppTheme.primaryColor.withOpacity(0.5),
                                          ),
                                        ),
                                      )
                                    : Icon(
                                        fileName.toLowerCase().endsWith('.pdf')
                                            ? LucideIcons.fileText
                                            : (isDeposit ? LucideIcons.fileText : LucideIcons.image),
                                        size: 56,
                                        color: AppTheme.primaryColor.withOpacity(0.5),
                                      ),
                          ),
                        ),
                      ),
                      Padding(
                        padding: const EdgeInsets.symmetric(horizontal: 16),
                        child: Text(
                          fileName,
                          style: const TextStyle(fontWeight: FontWeight.w700, fontSize: 13),
                          textAlign: TextAlign.center,
                          maxLines: 1,
                          overflow: TextOverflow.ellipsis,
                        ),
                      ),
                      const SizedBox(height: 4),
                      const Text(
                        'File ready for submission',
                        style: TextStyle(color: AppTheme.success, fontSize: 12, fontWeight: FontWeight.bold),
                      ),
                      const SizedBox(height: 14),
                    ],
                  ),
                ),
              ),
              const SizedBox(height: 16),
              if (docUrl != null) ...[
                SizedBox(
                  width: double.infinity,
                  height: 48,
                  child: OutlinedButton.icon(
                    onPressed: () async {
                      final uri = Uri.parse(docUrl);
                      if (await canLaunchUrl(uri)) {
                        await launchUrl(uri, mode: LaunchMode.externalApplication);
                      } else {
                        if (!mounted) return;
                        ScaffoldMessenger.of(context).showSnackBar(
                          const SnackBar(content: Text('Could not open document.')),
                        );
                      }
                    },
                    icon: const Icon(LucideIcons.externalLink, size: 18),
                    label: const Text(
                      'Preview Full Document',
                      style: TextStyle(fontWeight: FontWeight.bold, fontSize: 15),
                    ),
                    style: OutlinedButton.styleFrom(
                      foregroundColor: AppTheme.primaryColor,
                      side: const BorderSide(color: AppTheme.primaryColor, width: 1.5),
                      shape: RoundedRectangleBorder(
                        borderRadius: BorderRadius.circular(16),
                      ),
                    ),
                  ),
                ),
              ],
              if (isBankDoc) ...[
                const SizedBox(height: 8),
                SizedBox(
                  width: double.infinity,
                  height: 44,
                  child: TextButton.icon(
                    onPressed: () {
                      Navigator.pop(context);
                      _showDocumentSelectionSheet(docType);
                    },
                    icon: const Icon(LucideIcons.refreshCw, size: 16),
                    label: Text(
                      'Re-upload or Replace $docType',
                      style: const TextStyle(fontWeight: FontWeight.bold),
                    ),
                    style: TextButton.styleFrom(
                      foregroundColor: const Color(0xFF0F3260),
                    ),
                  ),
                ),
              ],
              if (isCor) ...[
                const SizedBox(height: 8),
                SizedBox(
                  width: double.infinity,
                  height: 44,
                  child: TextButton.icon(
                    onPressed: () {
                      Navigator.pop(context);
                      _handleCorUpload();
                    },
                    icon: const Icon(LucideIcons.refreshCw, size: 16),
                    label: const Text(
                      'Re-upload or Replace COR',
                      style: TextStyle(fontWeight: FontWeight.bold),
                    ),
                    style: TextButton.styleFrom(
                      foregroundColor: const Color(0xFF0F3260),
                    ),
                  ),
                ),
              ],
              const SizedBox(height: 8),
              SizedBox(
                width: double.infinity,
                height: 48,
                child: ElevatedButton(
                  onPressed: () => Navigator.pop(context),
                  style: ElevatedButton.styleFrom(
                    backgroundColor: AppTheme.primaryColor,
                    foregroundColor: Colors.white,
                    shape: RoundedRectangleBorder(
                      borderRadius: BorderRadius.circular(16),
                    ),
                    elevation: 0,
                  ),
                  child: const Text(
                    'Done',
                    style: TextStyle(fontWeight: FontWeight.bold, fontSize: 15),
                  ),
                ),
              ),
            ],
          ),
        );
      },
    );
  }

  Widget _buildHeader(BuildContext context) {
    final topPadding = MediaQuery.of(context).padding.top;
    final canPop = Navigator.canPop(context);

    return Container(
      padding: EdgeInsets.fromLTRB(16, topPadding + 10, 24, 24),
      decoration: const BoxDecoration(
        color: AppTheme.primaryColor,
        borderRadius: BorderRadius.only(
          bottomLeft: Radius.circular(32),
          bottomRight: Radius.circular(32),
        ),
        border: Border(
          bottom: BorderSide(
            color: Color(0xFFFBC02D), // Golden Yellow Bottom Accent Line
            width: 3.0,
          ),
        ),
      ),
      child: Row(
        children: [
          if (canPop)
            IconButton(
              icon: const Icon(
                LucideIcons.chevronLeft,
                color: Colors.white,
                size: 24,
              ),
              onPressed: () => Navigator.pop(context),
            ),
          const SizedBox(width: 8),
          Expanded(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                const Text(
                  'Document Submission',
                  style: TextStyle(
                    fontSize: 21,
                    fontWeight: FontWeight.w900,
                    color: Colors.white,
                    letterSpacing: -0.5,
                  ),
                ),
                const SizedBox(height: 4),
                Wrap(
                  crossAxisAlignment: WrapCrossAlignment.center,
                  spacing: 6,
                  runSpacing: 2,
                  children: [
                    Text(
                      'Complete your application',
                      style: TextStyle(
                        fontSize: 13,
                        color: Colors.white.withOpacity(0.75),
                        fontWeight: FontWeight.w500,
                      ),
                    ),
                    Text(
                      '• ${_activeTerm.displayString}',
                      style: const TextStyle(
                        fontSize: 11.5,
                        color: Color(0xFFFBC02D),
                        fontWeight: FontWeight.w800,
                      ),
                    ),
                  ],
                ),
              ],
            ),
          ),
          Container(
            padding: const EdgeInsets.all(10),
            decoration: BoxDecoration(
              color: Colors.white.withOpacity(0.15),
              borderRadius: BorderRadius.circular(14),
            ),
            child: const Icon(
              LucideIcons.fileUp,
              color: Colors.white,
              size: 20,
            ),
          ),
        ],
      ),
    );
  }

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      backgroundColor: context.bgC,
      body: Column(
        children: [
          _buildHeader(context),
          _buildCustomStepIndicator(),
          Expanded(
            child: SingleChildScrollView(
              physics: const BouncingScrollPhysics(),
              padding: const EdgeInsets.fromLTRB(20, 8, 20, 20),
              child: _buildCurrentStepContent(),
            ),
          ),
          _buildStepNavigationButtons(),
        ],
      ),
    );
  }

  Widget _buildCustomStepIndicator() {
    return Container(
      margin: const EdgeInsets.fromLTRB(24, 20, 24, 12),
      padding: const EdgeInsets.symmetric(vertical: 14, horizontal: 16),
      decoration: BoxDecoration(
        color: context.surfaceC,
        borderRadius: BorderRadius.circular(20),
        border: Border.all(color: context.crispBorder, width: 1.5),
        boxShadow: AppTheme.softShadow,
      ),
      child: Row(
        children: [
          _buildStepNode(0, 'Guide', LucideIcons.bookOpen),
          _buildStepConnector(0),
          _buildStepNode(1, 'Files', LucideIcons.fileText),
          _buildStepConnector(1),
          _buildStepNode(2, 'Final', LucideIcons.checkCircle),
        ],
      ),
    );
  }

  Widget _buildStepNode(int stepIndex, String title, IconData fallbackIcon) {
    final isCompleted = _currentStep > stepIndex;
    final isActive = _currentStep == stepIndex;

    Color nodeBgColor = context.bgC;
    Color nodeContentColor = context.textSec;
    Border? border = Border.all(color: context.crispBorder, width: 1.5);

    if (isCompleted) {
      nodeBgColor = AppTheme.primaryColor;
      nodeContentColor = const Color(0xFFFBC02D); // Golden Yellow Icon/Number
      border = null;
    } else if (isActive) {
      nodeBgColor = const Color(0xFFFBC02D); // Golden Yellow Active
      nodeContentColor = AppTheme.primaryColor; // Navy Text
      border = null;
    }

    return Column(
      mainAxisSize: MainAxisSize.min,
      children: [
        AnimatedContainer(
          duration: const Duration(milliseconds: 300),
          width: 36,
          height: 36,
          decoration: BoxDecoration(
            color: nodeBgColor,
            shape: BoxShape.circle,
            border: border,
            boxShadow: isActive
                ? [
                    BoxShadow(
                      color: const Color(0xFFFBC02D).withOpacity(0.3),
                      blurRadius: 8,
                      spreadRadius: 1,
                    )
                  ]
                : null,
          ),
          alignment: Alignment.center,
          child: isCompleted
              ? Icon(LucideIcons.check, color: nodeContentColor, size: 18)
              : Text(
                  '${stepIndex + 1}',
                  style: TextStyle(
                    color: nodeContentColor,
                    fontSize: 14,
                    fontWeight: FontWeight.w900,
                  ),
                ),
        ),
        const SizedBox(height: 6),
        Text(
          title,
          style: TextStyle(
            color: isActive ? AppTheme.primaryColor : context.textSec,
            fontSize: 11,
            fontWeight: isActive ? FontWeight.w900 : FontWeight.w600,
          ),
        ),
      ],
    );
  }

  Widget _buildStepConnector(int precedingStep) {
    final isFilled = _currentStep > precedingStep;
    return Expanded(
      child: Container(
        margin: const EdgeInsets.only(bottom: 16, left: 8, right: 8),
        height: 3,
        decoration: BoxDecoration(
          color: isFilled ? AppTheme.primaryColor : context.crispBorder,
          borderRadius: BorderRadius.circular(1.5),
        ),
      ),
    );
  }

  Widget _buildCurrentStepContent() {
    switch (_currentStep) {
      case 0:
        return _buildStep1();
      case 1:
        return _buildStep2();
      case 2:
        return _buildStep3();
      default:
        return const SizedBox.shrink();
    }
  }

  Widget _buildStepNavigationButtons() {
    final isLastStep = _currentStep == 2;
    return SafeArea(
      top: false,
      child: Container(
        padding: const EdgeInsets.fromLTRB(20, 12, 20, 20),
        decoration: BoxDecoration(
          color: context.surfaceC,
          border: Border(top: BorderSide(color: context.crispBorder, width: 1.5)),
        ),
        child: Row(
          children: [
            if (_currentStep > 0)
              Expanded(
                child: SizedBox(
                  height: 52,
                  child: OutlinedButton(
                    onPressed: _isUploading ? null : _handleBack,
                    style: OutlinedButton.styleFrom(
                      foregroundColor: AppTheme.primaryColor,
                      side: const BorderSide(color: AppTheme.primaryColor, width: 1.5),
                      shape: RoundedRectangleBorder(
                        borderRadius: BorderRadius.circular(16),
                      ),
                    ),
                    child: const Text('Back', style: TextStyle(fontWeight: FontWeight.bold, fontSize: 15)),
                  ),
                ),
              ),
            if (_currentStep > 0) const SizedBox(width: 16),
            Expanded(
              child: Container(
                height: 52,
                decoration: BoxDecoration(
                  borderRadius: BorderRadius.circular(16),
                  color: AppTheme.primaryColor,
                  boxShadow: [
                    BoxShadow(
                      color: const Color(0xFFFBC02D).withOpacity(0.15),
                      blurRadius: 10,
                      offset: const Offset(0, 4),
                    )
                  ],
                ),
                child: ElevatedButton(
                  onPressed: _isUploading ? null : _handleContinue,
                  style: ElevatedButton.styleFrom(
                    backgroundColor: Colors.transparent,
                    foregroundColor: Colors.white,
                    shadowColor: Colors.transparent,
                    shape: RoundedRectangleBorder(
                      borderRadius: BorderRadius.circular(16),
                    ),
                  ),
                  child: Text(
                    isLastStep ? 'Submit Application' : 'Continue',
                    style: const TextStyle(fontWeight: FontWeight.w800, fontSize: 15),
                  ),
                ),
              ),
            ),
          ],
        ),
      ),
    );
  }

  void _handleBack() {
    if (_currentStep > 0) {
      setState(() {
        _currentStep -= 1;
      });
    }
  }

  Future<void> _handleContinue() async {
    if (_currentStep == 1) {
      if (!_formKey.currentState!.validate()) {
        return;
      }
      if (_submissionPdfUrl == null) {
        ScaffoldMessenger.of(context).showSnackBar(
          const SnackBar(
            content: Text('Please upload your ID document and signature before continuing.'),
            backgroundColor: AppTheme.error,
            behavior: SnackBarBehavior.floating,
          ),
        );
        return;
      }
      if (_frontNameMatches != true) {
        ScaffoldMessenger.of(context).showSnackBar(
          const SnackBar(
            content: Text('The name on your school ID does not match your registered profile. Please scan your own valid school ID again.'),
            backgroundColor: AppTheme.error,
            behavior: SnackBarBehavior.floating,
          ),
        );
        return;
      }
      final latestTerm = await AcademicTermService.syncActiveTerm();
      if (!mounted) return;
      setState(() => _activeTerm = latestTerm);
      if (_stickerValidated != true || !_isStickerMatchingActiveTerm(latestTerm)) {
        setState(() {
          _stickerValidated = false;
          _pdfFeedback =
              'Active period requires ${latestTerm.displayString}. Please re-scan your Back ID sticker.';
        });
        ScaffoldMessenger.of(context).showSnackBar(
          SnackBar(
            content: Text('The academic year or semester on your ID sticker does not match the required period (${latestTerm.displayString}). Please scan the correct ID.'),
            backgroundColor: AppTheme.error,
            behavior: SnackBarBehavior.floating,
          ),
        );
        return;
      }
      if (_backBirthdateMatches == false) {
        ScaffoldMessenger.of(context).showSnackBar(
          const SnackBar(
            content: Text('The birthdate on your school ID does not match your registered information. Please check your ID and try again.'),
            backgroundColor: AppTheme.error,
            behavior: SnackBarBehavior.floating,
          ),
        );
        return;
      }
      if (_corUrl == null) {
        ScaffoldMessenger.of(context).showSnackBar(
          const SnackBar(
            content: Text('Please upload your Certificate of Registration (COR) in PDF format before continuing.'),
            backgroundColor: AppTheme.error,
            behavior: SnackBarBehavior.floating,
          ),
        );
        return;
      }
      if (_corValidated != true) {
        ScaffoldMessenger.of(context).showSnackBar(
          const SnackBar(
            content: Text('Your COR does not match your registered name or the current academic year and semester. Please upload the correct COR.'),
            backgroundColor: AppTheme.error,
            behavior: SnackBarBehavior.floating,
          ),
        );
        return;
      }
      if (_atmCardUrl == null && _depositSlipUrl == null) {
        ScaffoldMessenger.of(context).showSnackBar(
          const SnackBar(
            content: Text('Please upload at least one banking requirement (ATM Proof or Deposit Slip) before continuing.'),
            backgroundColor: AppTheme.error,
            behavior: SnackBarBehavior.floating,
          ),
        );
        return;
      }
      if (_atmCardUrl != null && (_atmProofNameMatches == false || _atmProofSaMatches == false)) {
        ScaffoldMessenger.of(context).showSnackBar(
          const SnackBar(
            content: Text('The account holder\'s name or SA number does not match your registered information. Please upload the correct ATM Proof.'),
            backgroundColor: AppTheme.error,
            behavior: SnackBarBehavior.floating,
          ),
        );
        return;
      }
    }
    if (_currentStep < 2) {
      setState(() {
        _currentStep += 1;
      });
    } else {
      final latestTerm = await AcademicTermService.syncActiveTerm();
      if (!mounted) return;
      if (_stickerValidated != true || !_isStickerMatchingActiveTerm(latestTerm)) {
        setState(() {
          _activeTerm = latestTerm;
          _stickerValidated = false;
          _currentStep = 1;
          _pdfFeedback =
              'Active period updated to ${latestTerm.displayString}. Please re-scan your Back ID sticker.';
        });
        ScaffoldMessenger.of(context).showSnackBar(
          SnackBar(
            content: Text('Active period is now ${latestTerm.displayString}. Please re-scan your Back ID sticker matching this period before submitting.'),
            backgroundColor: AppTheme.error,
            behavior: SnackBarBehavior.floating,
          ),
        );
        return;
      }
      setState(() => _isUploading = true);
      try {
        final user = _authService.currentUser;
        if (user != null) {
          final doc = await _authService.getStudentProfile(
            user.id,
          );
          final data = doc;
          final String studentId =
              data?['studentId'] ?? 'Unknown ID';
          final String fullName = data?['fullName'] ?? 'Student';

          Map<String, dynamic> documents = {};
          if (data != null && data['documents'] is Map) {
            documents = Map<String, dynamic>.from(data['documents']);
          }
          if (_atmCardUrl != null) {
            documents['atmCardUrl'] = _atmCardUrl;
            documents['atm_card_url'] = _atmCardUrl;
            documents['atmCardFileName'] = _atmCardFileName;
            documents['atm_card_file_name'] = _atmCardFileName;
          }
          if (_depositSlipUrl != null) {
            documents['depositSlipUrl'] = _depositSlipUrl;
            documents['deposit_slip_url'] = _depositSlipUrl;
            documents['depositSlipFileName'] = _depositSlipFileName;
            documents['deposit_slip_file_name'] = _depositSlipFileName;
          }
          final String proofTypeSummary = (_atmCardUrl != null && _depositSlipUrl != null)
              ? 'ATM Card & Deposit Slip'
              : (_depositSlipUrl != null ? 'Deposit Slip' : 'ATM Card');
          documents['atmProofType'] = proofTypeSummary;
          documents['atm_proof_type'] = proofTypeSummary;

          documents['submissionPdfUrl'] = _submissionPdfUrl;
          documents['submission_pdf_url'] = _submissionPdfUrl;
          documents['submissionPdfName'] = _pdfFileName;
          documents['submission_pdf_name'] = _pdfFileName;
          if (_idFrontUrl != null) {
            documents['idFrontUrl'] = _idFrontUrl;
            documents['id_front_url'] = _idFrontUrl;
          }
          if (_idBackUrl != null) {
            documents['idBackUrl'] = _idBackUrl;
            documents['id_back_url'] = _idBackUrl;
          }
          // COR data is stored only inside the documents JSON (no new table columns required)
          if (_corUrl != null) {
            documents['corUrl'] = _corUrl;
            documents['cor_url'] = _corUrl;
            documents['corFileName'] = _corFileName;
            documents['cor_file_name'] = _corFileName;
            documents['corValidated'] = _corValidated;
            documents['cor_validated'] = _corValidated;
            documents['corNameMatches'] = _corNameMatches;
            documents['cor_name_matches'] = _corNameMatches;
            documents['corYearMatches'] = _corYearMatches;
            documents['cor_year_matches'] = _corYearMatches;
            documents['corSemesterMatches'] = _corSemesterMatches;
            documents['cor_semester_matches'] = _corSemesterMatches;
            documents['corAcademicYear'] = _corAcademicYear;
            documents['cor_academic_year'] = _corAcademicYear;
            documents['corSemester'] = _corSemester;
            documents['cor_semester'] = _corSemester;
            documents['corExtractedName'] = _corExtractedName;
            documents['cor_extracted_name'] = _corExtractedName;
            documents['corValidationEngine'] = _corEngine;
            documents['corValidatedAt'] = DateTime.now().toUtc().toIso8601String();
          }
          String effectiveSa = _saController.text.trim();
          if (effectiveSa.isEmpty || effectiveSa.toUpperCase() == 'N/A') {
            if (_atmExtractedSaNumber != null &&
                _atmExtractedSaNumber!.trim().isNotEmpty &&
                _atmExtractedSaNumber!.trim().toUpperCase() != 'N/A') {
              effectiveSa = _atmExtractedSaNumber!.trim();
            } else if (documents['saNumber'] != null &&
                documents['saNumber'].toString().trim().isNotEmpty &&
                documents['saNumber'].toString().trim().toUpperCase() != 'N/A') {
              effectiveSa = documents['saNumber'].toString().trim();
            }
          }

          documents['saNumber'] = effectiveSa;
          documents['sa_number'] = effectiveSa;
          documents['saVerificationStatus'] = 'Verified';
          documents['sa_verification_status'] = 'Verified';
          documents['idValidationStatus'] = 'Verified';
          documents['id_validation_status'] = 'Verified';
          documents['corValidationStatus'] = 'Verified';
          documents['cor_validation_status'] = 'Verified';
          documents['saAdminConfirmed'] = false;
          documents['sa_admin_confirmed'] = false;
          documents['saConfirmedAt'] = null;
          documents['sa_confirmed_at'] = null;
          documents['saConfirmedBy'] = null;
          documents['sa_confirmed_by'] = null;
          documents['idAdminConfirmed'] = false;
          documents['id_admin_confirmed'] = false;
          documents['idConfirmedAt'] = null;
          documents['id_confirmed_at'] = null;
          documents['idConfirmedBy'] = null;
          documents['id_confirmed_by'] = null;
          if (_stickerAcademicYear != null) {
            documents['academicYear'] = _stickerAcademicYear;
            documents['academic_year'] = _stickerAcademicYear;
          }
          if (_stickerSemester != null) documents['semester'] = _stickerSemester;
          if (_stickerValidated != null) {
            documents['stickerValidated'] = _stickerValidated;
            documents['sticker_validated'] = _stickerValidated;
          }
          if (_stickerOverriddenForAdmin != null) {
            documents['stickerOverriddenForAdmin'] = _stickerOverriddenForAdmin;
          }

          if (_frontNameMatches != null) {
            documents['frontNameMatches'] = _frontNameMatches;
            documents['front_name_matches'] = _frontNameMatches;
          }
          if (_frontExtractedName != null) {
            documents['frontExtractedName'] = _frontExtractedName;
            documents['front_extracted_name'] = _frontExtractedName;
          }
          if (_backBirthdate != null) {
            documents['backBirthdate'] = _backBirthdate;
            documents['back_birthdate'] = _backBirthdate;
          }
          if (_backBirthdateMatches != null) {
            documents['backBirthdateMatches'] = _backBirthdateMatches;
            documents['back_birthdate_matches'] = _backBirthdateMatches;
          }
          if (_atmProofNameMatches != null) {
            documents['atmNameMatches'] = _atmProofNameMatches;
            documents['atm_name_matches'] = _atmProofNameMatches;
          }
          if (_atmProofSaMatches != null) {
            documents['atmSaMatches'] = _atmProofSaMatches;
            documents['atm_sa_matches'] = _atmProofSaMatches;
          }
          if (_atmExtractedName != null) {
            documents['atmExtractedName'] = _atmExtractedName;
            documents['atm_extracted_name'] = _atmExtractedName;
          }
          if (_atmExtractedSaNumber != null) {
            documents['atmExtractedSaNumber'] = _atmExtractedSaNumber;
            documents['atm_extracted_sa_number'] = _atmExtractedSaNumber;
          }

          final Map<String, dynamic> studentPayload = {
            'status': 'Verified',
            'saNumber': effectiveSa,
            'sa_number': effectiveSa,
            'saVerificationStatus': 'Verified',
            'sa_verification_status': 'Verified',
            'idValidationStatus': 'Verified',
            'id_validation_status': 'Verified',
            'submissionPdfUrl': _submissionPdfUrl,
            'submission_pdf_url': _submissionPdfUrl,
            'submissionPdfName': _pdfFileName,
            'submission_pdf_name': _pdfFileName,
            'atmProofType': proofTypeSummary,
            'atm_proof_type': proofTypeSummary,
            'documents': documents,
            'pdfVerified': true,
            'academicYear': _stickerAcademicYear ?? AcademicTermService.currentTerm.academicYear,
            'academic_year': _stickerAcademicYear ?? AcademicTermService.currentTerm.academicYear,
            'semester': _stickerSemester ?? AcademicTermService.currentTerm.semester,
            'stickerValidated': _stickerValidated ?? true,
            'sticker_validated': _stickerValidated ?? true,
            'frontNameMatches': _frontNameMatches,
            'front_name_matches': _frontNameMatches,
            'frontExtractedName': _frontExtractedName,
            'front_extracted_name': _frontExtractedName,
            'backBirthdate': _backBirthdate,
            'back_birthdate': _backBirthdate,
            'backBirthdateMatches': _backBirthdateMatches,
            'back_birthdate_matches': _backBirthdateMatches,
            'atmNameMatches': _atmProofNameMatches,
            'atm_name_matches': _atmProofNameMatches,
            'atmSaMatches': _atmProofSaMatches,
            'atm_sa_matches': _atmProofSaMatches,
            'atmExtractedName': _atmExtractedName,
            'atm_extracted_name': _atmExtractedName,
            'atmExtractedSaNumber': _atmExtractedSaNumber,
            'atm_extracted_sa_number': _atmExtractedSaNumber,
            'createdAt': DateTime.now().toUtc().toIso8601String(),
            'submittedAt': DateTime.now().toUtc().toIso8601String(),
            'submitted_at': DateTime.now().toUtc().toIso8601String(),
            'requiresResubmission': false,
            'adminRemarks': null,
          };
          if (_atmCardUrl != null) {
            studentPayload['atmCardUrl'] = _atmCardUrl;
            studentPayload['atm_card_url'] = _atmCardUrl;
            studentPayload['atmCardFileName'] = _atmCardFileName;
          }
          if (_depositSlipUrl != null) {
            studentPayload['depositSlipUrl'] = _depositSlipUrl;
            studentPayload['deposit_slip_url'] = _depositSlipUrl;
            studentPayload['depositSlipFileName'] = _depositSlipFileName;
          }
          if (_idFrontUrl != null) {
            studentPayload['idFrontUrl'] = _idFrontUrl;
            studentPayload['id_front_url'] = _idFrontUrl;
          }
          if (_idBackUrl != null) {
            studentPayload['idBackUrl'] = _idBackUrl;
            studentPayload['id_back_url'] = _idBackUrl;
          }
          if (_corUrl != null) {
            studentPayload['corUrl'] = _corUrl;
            studentPayload['cor_url'] = _corUrl;
            studentPayload['corFileName'] = _corFileName;
            studentPayload['cor_file_name'] = _corFileName;
            studentPayload['corValidated'] = _corValidated;
            studentPayload['cor_validated'] = _corValidated;
            studentPayload['corSubmittedAt'] = DateTime.now().toUtc().toIso8601String();
            studentPayload['cor_submitted_at'] = DateTime.now().toUtc().toIso8601String();
          }

          await _authService.updateStudentProfile(
            user.id,
            studentPayload,
            notifyProfileUpdate: false,
          );

          final notificationService = NotificationService();
          await notificationService.sendNotification(
            studentId: user.id,
            title: 'Documents Verified & Submitted',
            message: 'Your scholarship documents have been automatically verified and recorded for admin confirmation.',
            type: 'success',
          );
          final String termLabel = (_stickerAcademicYear != null &&
                  _stickerAcademicYear!.trim().isNotEmpty &&
                  _stickerSemester != null &&
                  _stickerSemester!.trim().isNotEmpty)
              ? 'AY ${_stickerAcademicYear!.trim()} • ${_stickerSemester!.trim()}'
              : _activeTerm.displayString;
          final String studentTag = (studentId.trim().isNotEmpty &&
                  studentId.trim() != 'Unknown ID')
              ? ' (${studentId.trim()})'
              : '';
          await notificationService.sendNotification(
            studentId: 'superadmin',
            title: 'New Submission: Student Requirement Uploaded',
            message: '$fullName$studentTag uploaded scholarship requirements for $termLabel.',
            type: 'info',
          );

          await _auditService.logActivity(
            action: _corUrl != null
                ? 'Submitted ID, COR, and scholarship documents for verification'
                : 'Submitted documents for scholarship verification',
            userName: fullName,
            role: 'Student',
            studentId: studentId,
          );
        }

        if (!mounted) return;
        
        ScaffoldMessenger.of(context).showSnackBar(
          const SnackBar(
            content: Text('Documents submitted successfully!'),
            backgroundColor: AppTheme.success,
            behavior: SnackBarBehavior.floating,
          ),
        );

        if (Navigator.canPop(context)) {
          Navigator.pop(context);
        } else {
          setState(() {
            _currentStep = 0;
            _submissionPdfUrl = null;
            _pdfFeedback = null;
            _pdfFileName = null;
            _atmCardUrl = null;
            _atmCardFeedback = null;
            _atmCardFileName = null;
            _atmProofBytes = null;
            _atmProofIsPdf = false;
            _depositSlipUrl = null;
            _depositSlipFeedback = null;
            _depositSlipFileName = null;
            _depositSlipBytes = null;
            _depositSlipIsPdf = false;
            _corUrl = null;
            _corFileName = null;
            _corFeedback = null;
            _corValidated = null;
            _corNameMatches = null;
            _corYearMatches = null;
            _corSemesterMatches = null;
            _corExtractedName = null;
            _corAcademicYear = null;
            _corSemester = null;
            _corEngine = null;
          });
        }
      } catch (e) {
        if (!mounted) return;
        ScaffoldMessenger.of(context).showSnackBar(
          SnackBar(
            content: Text('Failed to submit documents: $e'),
            backgroundColor: AppTheme.error,
            behavior: SnackBarBehavior.floating,
          ),
        );
      } finally {
        if (mounted) setState(() => _isUploading = false);
      }
    }
  }

  Widget _buildStep1() {
    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        const SizedBox(height: 10),
        Container(
          padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 10),
          decoration: BoxDecoration(
            color: AppTheme.primaryColor.withOpacity(0.06),
            borderRadius: BorderRadius.circular(14),
            border: Border.all(color: AppTheme.primaryColor.withOpacity(0.18)),
          ),
          child: Row(
            children: [
              Icon(
                LucideIcons.calendarCheck,
                size: 16,
                color: context.isDark ? const Color(0xFFFBC02D) : AppTheme.primaryColor,
              ),
              const SizedBox(width: 10),
              Expanded(
                child: Text(
                  'Active Submission Period: ${_activeTerm.displayString}',
                  style: TextStyle(
                    fontSize: 12.5,
                    fontWeight: FontWeight.w800,
                    color: context.isDark ? Colors.white : const Color(0xFF0F3260),
                  ),
                ),
              ),
            ],
          ),
        ),
        const SizedBox(height: 16),
        const Text(
          'Submission Protocol',
          style: TextStyle(fontWeight: FontWeight.w900, fontSize: 18, color: Color(0xFF0F3260)),
        ),
        const SizedBox(height: 8),
        Text(
          'Please ensure you have high-quality scans of the following requirements ready:',
          style: TextStyle(color: context.textSec, fontSize: 13, fontWeight: FontWeight.w500),
        ),
        const SizedBox(height: 20),
        _bulletPoint('Camera Capture: Front and Back of Student ID (valid ${_activeTerm.displayString} sticker required)'),
        _bulletPoint('Digital Signature: Draw signature directly in the app'),
        _bulletPoint('Certificate of Registration (COR) for the current semester (PDF file only)'),
        _bulletPoint('ATM Card Proof (Scan or photo of your Landbank ATM Card)'),
        _bulletPoint('Deposit Slip Proof (Scan or photo of Bank Deposit Slip / Receipt)'),
        const SizedBox(height: 28),
        Container(
          padding: const EdgeInsets.all(20),
          decoration: BoxDecoration(
            color: const Color(0xFFFBC02D).withOpacity(0.08), // Light Yellow tint
            borderRadius: BorderRadius.circular(20),
            border: Border.all(color: const Color(0xFFFBC02D).withOpacity(0.2)),
          ),
          child: Column(
            children: [
              Row(
                children: [
                  Container(
                    padding: const EdgeInsets.all(8),
                    decoration: const BoxDecoration(
                      color: Color(0xFFFBC02D),
                      shape: BoxShape.circle,
                    ),
                    child: const Icon(
                      LucideIcons.shieldAlert,
                      color: Color(0xFF0F3260),
                      size: 16,
                    ),
                  ),
                  const SizedBox(width: 12),
                  const Text(
                    'Quality Check Required',
                    style: TextStyle(
                      color: Color(0xFF0F3260),
                      fontWeight: FontWeight.bold,
                      fontSize: 14,
                    ),
                  ),
                ],
              ),
              const SizedBox(height: 12),
              const Text(
                'Please ensure your ID captures are clear, well-lit, and easily readable. Your digital signature should be drawn clearly. A blurred or incomplete submission may lead to rejection.',
                style: TextStyle(
                  color: Color(0xFF0F3260),
                  fontSize: 12,
                  height: 1.45,
                  fontWeight: FontWeight.w500,
                ),
              ),
            ],
          ),
        ),
        const SizedBox(height: 20),
      ],
    );
  }

  Widget _bulletPoint(String text) {
    return Padding(
      padding: const EdgeInsets.symmetric(vertical: 8.0),
      child: Row(
        children: [
          Container(
            padding: const EdgeInsets.all(4),
            decoration: const BoxDecoration(
              color: AppTheme.success,
              shape: BoxShape.circle,
            ),
            child: const Icon(LucideIcons.check, size: 10, color: Colors.white),
          ),
          const SizedBox(width: 12),
          Expanded(
            child: Text(
              text,
              style: TextStyle(fontWeight: FontWeight.w600, fontSize: 13.5, color: context.textPri),
            ),
          ),
        ],
      ),
    );
  }

  Widget _buildStep2() {
    return Form(
      key: _formKey,
      child: Column(
        children: [
          if (_isUploading)
            Padding(
              padding: const EdgeInsets.symmetric(vertical: 20),
              child: Column(
                children: [
                  const CircularProgressIndicator(color: Color(0xFF0F3260)),
                  const SizedBox(height: 12),
                  Text(
                    'Uploading document...',
                    style: TextStyle(color: AppTheme.primaryColor, fontWeight: FontWeight.bold),
                  ),
                ],
              ),
            ),

          // SA Number Field
          Container(
            padding: const EdgeInsets.all(20),
            decoration: BoxDecoration(
              color: context.surfaceC,
              borderRadius: BorderRadius.circular(24),
              boxShadow: AppTheme.softShadow,
              border: Border.all(color: context.crispBorder, width: 1.5),
            ),
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Row(
                  children: [
                    const Icon(
                      LucideIcons.landmark,
                      size: 18,
                      color: AppTheme.primaryColor,
                    ),
                    const SizedBox(width: 10),
                    const Text(
                      'Banking Details',
                      style: TextStyle(fontWeight: FontWeight.bold, fontSize: 15, color: Color(0xFF0F3260)),
                    ),
                  ],
                ),
                const SizedBox(height: 16),
                TextFormField(
                  controller: _saController,
                  style: const TextStyle(fontWeight: FontWeight.w600, fontSize: 15),
                  decoration: InputDecoration(
                    labelText: 'SA Number',
                    hintText: 'Enter your 10 to 12-digit SA number',
                    prefixIcon: const Icon(LucideIcons.creditCard, size: 18),
                    counterText: "",
                    filled: true,
                    fillColor: context.bgC,
                    border: OutlineInputBorder(
                      borderRadius: BorderRadius.circular(14),
                      borderSide: BorderSide.none,
                    ),
                    enabledBorder: OutlineInputBorder(
                      borderRadius: BorderRadius.circular(14),
                      borderSide: BorderSide(color: context.crispBorder),
                    ),
                    focusedBorder: OutlineInputBorder(
                      borderRadius: BorderRadius.circular(14),
                      borderSide: const BorderSide(color: Color(0xFFFBC02D), width: 2),
                    ),
                  ),
                  keyboardType: TextInputType.number,
                  inputFormatters: [
                    FilteringTextInputFormatter.digitsOnly,
                  ],
                  maxLength: 12,
                  validator: (value) {
                    if (value == null || value.trim().isEmpty) {
                      return 'SA Number is required';
                    }
                    final trimmed = value.trim();
                    if (trimmed.length < 10 || trimmed.length > 12) {
                      return 'SA Number must be between 10 and 12 digits';
                    }
                    return null;
                  },
                ),
                const SizedBox(height: 12),
                Text(
                  'Please enter your official scholarship account number carefully.',
                  style: TextStyle(fontSize: 11, color: context.textSec, fontWeight: FontWeight.w500),
                ),
              ],
            ),
          ),
          const SizedBox(height: 24),

          _buildUploadCard(
            'ID Capture & Digital Signature',
            LucideIcons.camera,
            onTap: () => _handleUpload(),
            feedback: _pdfFeedback,
            subtitle: 'Scan Front & Back ID (${_activeTerm.displayString} sticker required) and sign',
            fileName: _pdfFileName,
          ),
          if (_pdfFileName != null)
            Container(
              margin: const EdgeInsets.only(bottom: 16),
              padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 8),
              decoration: BoxDecoration(
                color: (_frontNameMatches == true && _stickerValidated == true && _backBirthdateMatches == true)
                    ? const Color(0xFF10B981).withOpacity(0.08)
                    : const Color(0xFFEF4444).withOpacity(0.08),
                borderRadius: BorderRadius.circular(12),
                border: Border.all(
                  color: (_frontNameMatches == true && _stickerValidated == true && _backBirthdateMatches == true)
                      ? const Color(0xFF10B981).withOpacity(0.3)
                      : const Color(0xFFEF4444).withOpacity(0.3),
                ),
              ),
              child: Row(
                children: [
                  Icon(
                    (_frontNameMatches == true && _stickerValidated == true && _backBirthdateMatches == true)
                        ? LucideIcons.badgeCheck
                        : LucideIcons.alertTriangle,
                    size: 15,
                    color: (_frontNameMatches == true && _stickerValidated == true && _backBirthdateMatches == true)
                        ? const Color(0xFF059669)
                        : const Color(0xFFEF4444),
                  ),
                  const SizedBox(width: 8),
                  Expanded(
                    child: Text(
                      (_frontNameMatches == true && _stickerValidated == true && _backBirthdateMatches == true)
                          ? 'ID Verified: Name & ${_activeTerm.shortString} Sticker Validated'
                          : (_frontNameMatches == false
                              ? 'Name Mismatch: Registered name does not match ID'
                              : 'Sticker or Birthdate Mismatch: Back ID sticker must match ${_activeTerm.displayString}'),
                      style: TextStyle(
                        fontSize: 11,
                        fontWeight: FontWeight.bold,
                        color: (_frontNameMatches == true && _stickerValidated == true && _backBirthdateMatches == true)
                            ? const Color(0xFF059669)
                            : const Color(0xFFEF4444),
                      ),
                    ),
                  ),
                ],
              ),
            ),

          // Certificate of Registration (COR) — PDF only, unlocked after the School ID scan
          Opacity(
            opacity: _idScanCompleted ? 1.0 : 0.55,
            child: _buildUploadCard(
              'Certificate of Registration (COR)',
              LucideIcons.graduationCap,
              onTap: () => _handleCorUpload(),
              feedback: _corFeedback,
              subtitle: _idScanCompleted
                  ? 'Upload your COR for ${_activeTerm.displayString} (PDF only, max 10 MB)'
                  : 'Complete the School ID scan first to unlock this step',
              fileName: _corFileName,
            ),
          ),
          if (_corFileName != null && _corValidated == true)
            Container(
              margin: const EdgeInsets.only(bottom: 16),
              padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 8),
              decoration: BoxDecoration(
                color: const Color(0xFF10B981).withOpacity(0.08),
                borderRadius: BorderRadius.circular(12),
                border: Border.all(color: const Color(0xFF10B981).withOpacity(0.3)),
              ),
              child: Row(
                children: [
                  const Icon(LucideIcons.badgeCheck, size: 15, color: Color(0xFF059669)),
                  const SizedBox(width: 8),
                  Expanded(
                    child: Text(
                      'COR Verified: Name, AY ${_corAcademicYear ?? AcademicTermService.currentTerm.academicYear} & ${_corSemester ?? AcademicTermService.currentTerm.semester} matched',
                      style: const TextStyle(
                        fontSize: 11,
                        fontWeight: FontWeight.bold,
                        color: Color(0xFF059669),
                      ),
                    ),
                  ),
                ],
              ),
            ),

          _buildUploadCard(
            'ATM Proof',
            LucideIcons.creditCard,
            onTap: () => _showDocumentSelectionSheet('ATM Proof'),
            feedback: _atmCardFeedback,
            subtitle: _atmCardFileName != null
                ? 'ATM Proof attached: $_atmCardFileName'
                : 'Upload photo or document of your Landbank ATM card',
            fileName: _atmCardFileName,
          ),
          if (_atmCardFileName != null && _atmProofNameMatches != null)
            Container(
              margin: const EdgeInsets.only(bottom: 16),
              padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 8),
              decoration: BoxDecoration(
                color: (_atmProofNameMatches == true && _atmProofSaMatches == true)
                    ? const Color(0xFF10B981).withOpacity(0.08)
                    : const Color(0xFFEF4444).withOpacity(0.08),
                borderRadius: BorderRadius.circular(12),
                border: Border.all(
                  color: (_atmProofNameMatches == true && _atmProofSaMatches == true)
                      ? const Color(0xFF10B981).withOpacity(0.3)
                      : const Color(0xFFEF4444).withOpacity(0.3),
                ),
              ),
              child: Row(
                children: [
                  Icon(
                    (_atmProofNameMatches == true && _atmProofSaMatches == true)
                        ? LucideIcons.badgeCheck
                        : LucideIcons.alertTriangle,
                    size: 15,
                    color: (_atmProofNameMatches == true && _atmProofSaMatches == true)
                        ? const Color(0xFF059669)
                        : const Color(0xFFEF4444),
                  ),
                  const SizedBox(width: 8),
                  Expanded(
                    child: Text(
                      (_atmProofNameMatches == true && _atmProofSaMatches == true)
                          ? 'ATM Proof Verified: Name & SA Match'
                          : 'ATM Verification Failed: Details do not match',
                      style: TextStyle(
                        fontSize: 11,
                        fontWeight: FontWeight.bold,
                        color: (_atmProofNameMatches == true && _atmProofSaMatches == true)
                            ? const Color(0xFF059669)
                            : const Color(0xFFEF4444),
                      ),
                    ),
                  ),
                ],
              ),
            ),
          _buildUploadCard(
            'Deposit Slip',
            LucideIcons.fileText,
            onTap: () => _showDocumentSelectionSheet('Deposit Slip'),
            feedback: _depositSlipFeedback,
            subtitle: _depositSlipFileName != null
                ? 'Deposit Slip attached: $_depositSlipFileName'
                : 'Upload photo or document of your bank deposit slip',
            fileName: _depositSlipFileName,
          ),
        ],
      ),
    );
  }

  Widget _buildUploadCard(
    String label,
    IconData icon, {
    required VoidCallback onTap,
    String? feedback,
    bool isDuplicate = false,
    String subtitle = 'PDF, PNG or JPG (Max 5MB)',
    String? fileName,
  }) {
    final bool isCompleted =
        feedback != null && !isDuplicate && fileName != null;

    return Container(
      margin: const EdgeInsets.only(bottom: 16),
      decoration: BoxDecoration(
        color: context.surfaceC,
        borderRadius: BorderRadius.circular(24),
        boxShadow: AppTheme.softShadow,
        border: Border.all(
          color: isDuplicate
              ? AppTheme.error
              : (isCompleted
                    ? AppTheme.success.withOpacity(0.5)
                    : context.crispBorder),
          width: isCompleted || isDuplicate ? 2 : 1.5,
        ),
      ),
      child: Material(
        color: Colors.transparent,
        child: InkWell(
          onTap: isCompleted ? () => _showReviewSheet(label, fileName) : onTap,
          borderRadius: BorderRadius.circular(24),
          child: Padding(
            padding: const EdgeInsets.all(20),
            child: Column(
              children: [
                Row(
                  children: [
                    Container(
                      padding: const EdgeInsets.all(12),
                      decoration: BoxDecoration(
                        color: isCompleted
                            ? AppTheme.success.withOpacity(0.08)
                            : (isDuplicate
                                  ? AppTheme.error.withOpacity(0.08)
                                  : AppTheme.primaryColor.withOpacity(
                                      0.05,
                                    )),
                        borderRadius: BorderRadius.circular(16),
                      ),
                      child: Icon(
                        isCompleted
                            ? LucideIcons.fileCheck2
                            : (isDuplicate ? LucideIcons.copy : icon),
                        color: isCompleted
                            ? AppTheme.success
                            : (isDuplicate
                                  ? AppTheme.error
                                  : AppTheme.primaryColor),
                        size: 24,
                      ),
                    ),
                    const SizedBox(width: 16),
                    Expanded(
                      child: Column(
                        crossAxisAlignment: CrossAxisAlignment.start,
                        children: [
                          Text(
                            label,
                            style: const TextStyle(
                              fontWeight: FontWeight.bold,
                              fontSize: 15,
                              color: Color(0xFF0F3260),
                            ),
                          ),
                          const SizedBox(height: 3),
                          Text(
                            isCompleted ? 'Tap to Review: $fileName' : subtitle,
                            style: TextStyle(
                              fontSize: 12,
                              fontWeight: FontWeight.w500,
                              color: isCompleted
                                  ? AppTheme.success
                                  : context.textSec,
                            ),
                          ),
                        ],
                      ),
                    ),
                    if (isCompleted)
                      Icon(
                        LucideIcons.externalLink,
                        size: 16,
                        color: AppTheme.success,
                      )
                    else
                      Icon(
                        LucideIcons.uploadCloud,
                        size: 18,
                        color: AppTheme.primaryColor,
                      ),
                  ],
                ),
                if (feedback != null) ...[
                  const SizedBox(height: 16),
                  Container(
                    width: double.infinity,
                    padding: const EdgeInsets.all(12),
                    decoration: BoxDecoration(
                      color: isCompleted
                          ? AppTheme.success.withOpacity(0.05)
                          : AppTheme.warning.withOpacity(0.05),
                      borderRadius: BorderRadius.circular(12),
                    ),
                    child: Row(
                      children: [
                        Icon(
                          isCompleted
                              ? LucideIcons.sparkles
                              : LucideIcons.alertCircle,
                          size: 14,
                          color: isCompleted
                              ? AppTheme.success
                              : AppTheme.warning,
                        ),
                        const SizedBox(width: 10),
                        Expanded(
                          child: Text(
                            feedback,
                            style: TextStyle(
                              fontSize: 11,
                              color: isCompleted
                                  ? AppTheme.success
                                  : AppTheme.warning,
                              fontWeight: FontWeight.bold,
                            ),
                          ),
                        ),
                      ],
                    ),
                  ),
                  if (isCompleted)
                    Padding(
                      padding: const EdgeInsets.only(top: 12),
                      child: Row(
                        mainAxisAlignment: MainAxisAlignment.end,
                        children: [
                          TextButton.icon(
                            onPressed: onTap,
                            icon: const Icon(LucideIcons.refreshCw, size: 13),
                            label: const Text(
                              'Re-upload',
                              style: TextStyle(fontSize: 12, fontWeight: FontWeight.bold),
                            ),
                            style: TextButton.styleFrom(
                              foregroundColor: AppTheme.primaryColor,
                              padding: const EdgeInsets.symmetric(
                                horizontal: 12,
                              ),
                            ),
                          ),
                        ],
                      ),
                    ),
                ],
              ],
            ),
          ),
        ),
      ),
    );
  }

  Widget _buildStep3() {
    return Column(
      children: [
        const SizedBox(height: 20),
        Container(
          padding: const EdgeInsets.all(24),
          decoration: BoxDecoration(
            color: AppTheme.success.withOpacity(0.08),
            shape: BoxShape.circle,
          ),
          child: const Icon(
            LucideIcons.checkCircle2,
            size: 64,
            color: AppTheme.success,
          ),
        ),
        const SizedBox(height: 24),
        const Text(
          'Verification Complete',
          style: TextStyle(fontSize: 22, fontWeight: FontWeight.w900, color: Color(0xFF0F3260)),
        ),
        const SizedBox(height: 12),
        Text(
          'Your documents have been processed and are ready for official filing.',
          textAlign: TextAlign.center,
          style: TextStyle(color: context.textSec, height: 1.5, fontSize: 13.5, fontWeight: FontWeight.w500),
        ),
        const SizedBox(height: 32),
        if (_pdfFileName != null) ...[
          _buildReviewItem(_pdfFileName!, 'ID Submission Document'),
          const SizedBox(height: 12),
        ],
        if (_corFileName != null) ...[
          _buildReviewItem(_corFileName!, 'Certificate of Registration (PDF)'),
          const SizedBox(height: 12),
        ],
        if (_atmCardFileName != null) ...[
          _buildReviewItem(_atmCardFileName!, 'ATM Card Proof'),
          const SizedBox(height: 12),
        ],
        if (_depositSlipFileName != null) ...[
          _buildReviewItem(_depositSlipFileName!, 'Deposit Slip Proof'),
          const SizedBox(height: 12),
        ],
        if (_pdfFileName == null && _corFileName == null && _atmCardFileName == null && _depositSlipFileName == null)
          Padding(
            padding: const EdgeInsets.symmetric(vertical: 20),
            child: Text(
              'No documents uploaded yet.',
              style: TextStyle(
                color: context.textSec,
                fontStyle: FontStyle.italic,
                fontWeight: FontWeight.w500,
              ),
            ),
          ),
        const SizedBox(height: 32),
      ],
    );
  }

  Widget _buildReviewItem(String name, String label) {
    return Container(
      padding: const EdgeInsets.all(16),
      decoration: BoxDecoration(
        color: context.surfaceC,
        borderRadius: BorderRadius.circular(16),
        border: Border.all(color: context.crispBorder, width: 1.5),
        boxShadow: AppTheme.softShadow,
      ),
      child: Row(
        children: [
          Container(
            padding: const EdgeInsets.all(8),
            decoration: BoxDecoration(
              color: AppTheme.primaryColor.withOpacity(0.05),
              borderRadius: BorderRadius.circular(10),
            ),
            child: Icon(
              label.contains('PDF') ? LucideIcons.fileText : LucideIcons.image,
              size: 20,
              color: AppTheme.primaryColor,
            ),
          ),
          const SizedBox(width: 16),
          Expanded(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text(
                  name,
                  style: const TextStyle(
                    fontWeight: FontWeight.bold,
                    fontSize: 14,
                    color: Color(0xFF0F3260),
                  ),
                  maxLines: 1,
                  overflow: TextOverflow.ellipsis,
                ),
                const SizedBox(height: 2),
                Text(
                  label,
                  style: TextStyle(fontSize: 11, color: context.textSec, fontWeight: FontWeight.w500),
                ),
              ],
            ),
          ),
        ],
      ),
    );
  }
}
