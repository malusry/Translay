use std::path::{Path, PathBuf};

use windows::{
    Win32::{
        Foundation::{ERROR_CANCELLED, HWND, S_FALSE, S_OK},
        System::Com::{
            CLSCTX_INPROC_SERVER, COINIT_APARTMENTTHREADED, CoCreateInstance, CoInitializeEx,
            CoTaskMemFree, CoUninitialize,
        },
        UI::Shell::{
            Common::COMDLG_FILTERSPEC, FOS_FILEMUSTEXIST, FOS_FORCEFILESYSTEM, FOS_NOCHANGEDIR,
            FOS_PATHMUSTEXIST, FOS_PICKFOLDERS, FileOpenDialog, IFileOpenDialog, IShellItem,
            SHCreateItemFromParsingName, SIGDN_FILESYSPATH,
        },
    },
    core::{HRESULT, PCWSTR},
};

struct ComApartmentGuard(bool);

impl ComApartmentGuard {
    fn init() -> Result<Self, String> {
        let hr = unsafe { CoInitializeEx(None, COINIT_APARTMENTTHREADED) };
        if hr == S_OK || hr == S_FALSE {
            Ok(Self(true))
        } else {
            // RPC_E_CHANGED_MODE means COM is already initialized on this thread in another mode.
            Ok(Self(false))
        }
    }
}

impl Drop for ComApartmentGuard {
    fn drop(&mut self) {
        if self.0 {
            unsafe {
                CoUninitialize();
            }
        }
    }
}

fn to_wide(value: &str) -> Vec<u16> {
    value.encode_utf16().chain(std::iter::once(0)).collect()
}

fn is_cancelled(error: &windows::core::Error) -> bool {
    error.code() == HRESULT::from_win32(ERROR_CANCELLED.0)
}

fn set_initial_folder(dialog: &IFileOpenDialog, initial_dir: Option<&Path>) {
    let Some(dir) = initial_dir.filter(|p| p.is_dir()) else {
        return;
    };
    let wide = to_wide(&dir.to_string_lossy());
    if let Ok(item) =
        unsafe { SHCreateItemFromParsingName::<_, _, IShellItem>(PCWSTR(wide.as_ptr()), None) }
    {
        let _ = unsafe { dialog.SetDefaultFolder(&item) };
    }
}

fn extract_result_path(dialog: &IFileOpenDialog) -> Result<PathBuf, String> {
    let item = unsafe { dialog.GetResult() }.map_err(|e| format!("读取所选路径失败：{e}"))?;
    let raw = unsafe { item.GetDisplayName(SIGDN_FILESYSPATH) }
        .map_err(|e| format!("读取路径名称失败：{e}"))?;
    let path_str = unsafe { raw.to_string() }.map_err(|e| format!("解码路径失败：{e}"))?;
    unsafe {
        CoTaskMemFree(Some(raw.0.cast()));
    }
    Ok(PathBuf::from(path_str))
}

/// Opens a native Windows file-picker dialog on a dedicated STA thread so it
/// never blocks the Tauri window or async runtime.
pub async fn pick_file(
    owner_hwnd: Option<isize>,
    title: String,
    filter_name: String,
    filter_pattern: String,
    initial_dir: Option<PathBuf>,
) -> Result<Option<PathBuf>, String> {
    let (tx, rx) = tokio::sync::oneshot::channel();
    std::thread::Builder::new()
        .name("translay-file-dialog".into())
        .spawn(move || {
            let result = pick_file_sync(
                owner_hwnd.map(|raw| HWND(raw as *mut _)),
                &title,
                &filter_name,
                &filter_pattern,
                initial_dir.as_deref(),
            );
            let _ = tx.send(result);
        })
        .map_err(|e| format!("无法打开文件选择器：{e}"))?;
    rx.await.map_err(|_| "文件选择已中断".to_owned())?
}

/// Opens a native Windows folder-picker dialog on a dedicated STA thread.
pub async fn pick_directory(
    owner_hwnd: Option<isize>,
    title: String,
    initial_dir: Option<PathBuf>,
) -> Result<Option<PathBuf>, String> {
    let (tx, rx) = tokio::sync::oneshot::channel();
    std::thread::Builder::new()
        .name("translay-folder-dialog".into())
        .spawn(move || {
            let result = pick_directory_sync(
                owner_hwnd.map(|raw| HWND(raw as *mut _)),
                &title,
                initial_dir.as_deref(),
            );
            let _ = tx.send(result);
        })
        .map_err(|e| format!("无法打开目录选择器：{e}"))?;
    rx.await.map_err(|_| "目录选择已中断".to_owned())?
}

fn pick_file_sync(
    owner: Option<HWND>,
    title: &str,
    filter_name: &str,
    filter_pattern: &str,
    initial_dir: Option<&Path>,
) -> Result<Option<PathBuf>, String> {
    let _com = ComApartmentGuard::init()?;
    let dialog: IFileOpenDialog =
        unsafe { CoCreateInstance(&FileOpenDialog, None, CLSCTX_INPROC_SERVER) }
            .map_err(|e| format!("初始化系统文件对话框失败：{e}"))?;

    let title_w = to_wide(title);
    let name_w = to_wide(filter_name);
    let spec_w = to_wide(filter_pattern);
    let filter = [COMDLG_FILTERSPEC {
        pszName: PCWSTR(name_w.as_ptr()),
        pszSpec: PCWSTR(spec_w.as_ptr()),
    }];

    unsafe {
        let mut options = dialog
            .GetOptions()
            .map_err(|e| format!("读取对话框选项失败：{e}"))?;
        options |= FOS_FILEMUSTEXIST | FOS_FORCEFILESYSTEM | FOS_NOCHANGEDIR;
        dialog
            .SetOptions(options)
            .map_err(|e| format!("设置对话框选项失败：{e}"))?;
        let _ = dialog.SetTitle(PCWSTR(title_w.as_ptr()));
        let _ = dialog.SetFileTypes(&filter);
        let _ = dialog.SetFileTypeIndex(1);
    }
    set_initial_folder(&dialog, initial_dir);

    match unsafe { dialog.Show(owner) } {
        Ok(()) => extract_result_path(&dialog).map(Some),
        Err(error) if is_cancelled(&error) => Ok(None),
        Err(error) => Err(format!("文件选择失败：{error}")),
    }
}

fn pick_directory_sync(
    owner: Option<HWND>,
    title: &str,
    initial_dir: Option<&Path>,
) -> Result<Option<PathBuf>, String> {
    let _com = ComApartmentGuard::init()?;
    let dialog: IFileOpenDialog =
        unsafe { CoCreateInstance(&FileOpenDialog, None, CLSCTX_INPROC_SERVER) }
            .map_err(|e| format!("初始化系统目录对话框失败：{e}"))?;

    let title_w = to_wide(title);
    unsafe {
        let mut options = dialog
            .GetOptions()
            .map_err(|e| format!("读取对话框选项失败：{e}"))?;
        options |= FOS_PICKFOLDERS | FOS_PATHMUSTEXIST | FOS_FORCEFILESYSTEM | FOS_NOCHANGEDIR;
        dialog
            .SetOptions(options)
            .map_err(|e| format!("设置对话框选项失败：{e}"))?;
        let _ = dialog.SetTitle(PCWSTR(title_w.as_ptr()));
    }
    set_initial_folder(&dialog, initial_dir);

    match unsafe { dialog.Show(owner) } {
        Ok(()) => extract_result_path(&dialog).map(Some),
        Err(error) if is_cancelled(&error) => Ok(None),
        Err(error) => Err(format!("目录选择失败：{error}")),
    }
}
